import { checkSecrets, createLogger, flushErrorReports, startErrorTracking } from '@llm-obs/db';
import { insertTraces, insertObservations } from './clickhouse';
import { processBatch, requestIdsOf, type DeadLetter } from './batch';
import { kafka, brokers, topic, deadLetterTopic, consumerGroup, ensureTopics, newProducer, sendDeadLetters, topicSettings } from './kafka';
import { startRetention } from './retention';
import { migrateClickHouse } from './migrate';
import { startHealthServer } from './health';
import { countBatch, timedInsert } from './metrics';

// Errors go to the tracker at SENTRY_DSN, if set (docs/logs.md)
startErrorTracking('worker');
const log = createLogger('worker');

const consumer = kafka.consumer({ groupId: consumerGroup });
const producer = newProducer();
// Timed, and their failures counted, for monitoring
const saveTraces = timedInsert('traces', insertTraces);
const saveObservations = timedInsert('observations', insertObservations);

async function start() {
    checkSecrets('worker'); // Stops here in production if a database password is a default
    startHealthServer(consumer); // Answers 503 until the worker is reading from Kafka; also serves /metrics
    topicSettings(); // Stops here with a clear message if the Kafka settings are wrong
    await migrateClickHouse(); // Run one worker the first time a migration moves a table
    await ensureTopics();
    await producer.connect();
    await consumer.connect();
    await consumer.subscribe({ topic, fromBeginning: true });
    log.info(`Subscribed to topic "${topic}" on ${brokers.join(', ')}`);
    startRetention();

    await consumer.run({
        eachBatch: async ({ batch }) => {
            let result;
            try {
                result = await processBatch(batch.messages, {
                    insertTraces: saveTraces,
                    insertObservations: saveObservations,
                    deadLetter: async (letters) => {
                        await sendDeadLetters(producer, batch.partition, letters);
                        reportDeadLetters(letters);
                    },
                });
            } catch (err) {
                // Kafka delivers the batch again. One batch mixes many requests: all are named.
                log.error('A batch could not be saved or dead-lettered, and will be read again', {
                    err,
                    events: batch.messages.length,
                    requestIds: requestIdsOf(batch.messages),
                });
                throw err;
            }
            countBatch(result);

            if (result.traces > 0 || result.observations > 0) {
                log.info(`Inserted ${result.traces} traces, ${result.observations} observations into ClickHouse`);
            }
        },
    });
}

// The worker handles failed events itself, so a tracker would never see them: they're reported
// here, with why they failed and the requests they came with.
function reportDeadLetters(letters: DeadLetter[]) {
    const reasons = [...new Set(letters.map((l) => `could not ${l.stage}: ${l.error}`))];
    log.error(`Sent ${letters.length} event(s) to "${deadLetterTopic}"`, {
        events: letters.length,
        reasons: reasons.slice(0, 10),
        requestIds: requestIdsOf(letters.map((l) => l.message)),
        advice: 'See them with: docker compose -f docker-compose.prod.yml exec worker node dead-letters.js',
    });
}

start().catch(async (err) => {
    log.error('Could not start', { err });
    await flushErrorReports();
    process.exit(1);
});
