import { insertTraces, insertObservations } from './clickhouse';
import { processBatch } from './batch';
import { kafka, brokers, topic, deadLetterTopic, ensureTopics, newProducer, sendDeadLetters, topicSettings } from './kafka';
import { startRetention } from './retention';
import { migrateClickHouse } from './migrate';
import { checkSecrets } from '@llm-obs/db';

const consumer = kafka.consumer({ groupId: 'llm-obs-worker-group' });
const producer = newProducer();

async function start() {
    checkSecrets('worker'); // Stops here in production if a database password is a default
    topicSettings(); // Stops here with a clear message if the Kafka settings are wrong
    await migrateClickHouse(); // Run one worker the first time a migration moves a table
    await ensureTopics();
    await producer.connect();
    await consumer.connect();
    await consumer.subscribe({ topic, fromBeginning: true });
    console.log(`[worker] Subscribed to topic "${topic}" on ${brokers.join(', ')}`);
    startRetention();

    await consumer.run({
        eachBatch: async ({ batch }) => {
            const result = await processBatch(batch.messages, {
                insertTraces,
                insertObservations,
                deadLetter: (letters) => sendDeadLetters(producer, batch.partition, letters),
            });

            if (result.traces > 0 || result.observations > 0) {
                console.log(
                    `[worker] Inserted ${result.traces} traces, ${result.observations} observations into ClickHouse`
                );
            }
            if (result.dead > 0) {
                console.error(
                    `[worker] Sent ${result.dead} event(s) to "${deadLetterTopic}". See them with: npm run dead-letters -w apps/worker`
                );
            }
        },
    });
}

start().catch((err) => {
    console.error('[worker] Startup error:', err);
    process.exit(1);
});
