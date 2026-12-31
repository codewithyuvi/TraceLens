import { Kafka, Partitioners, logLevel, type Admin, type Producer } from 'kafkajs';
import type { DeadLetter } from './batch';
import { createLogger } from '@llm-obs/db';
import { REQUEST_ID_HEADER, requestIdOf } from './batch';

const log = createLogger('worker');

export const brokers = (process.env.KAFKA_BROKERS || '127.0.0.1:9092').split(',');
export const topic = process.env.KAFKA_TRACE_TOPIC || 'llm-traces';
// Events the worker could not read or save wait here until they are replayed
export const deadLetterTopic = process.env.KAFKA_DEAD_LETTER_TOPIC || `${topic}-dead-letter`;
// Workers in the same group share the partitions; a separate group reads every event again
export const consumerGroup = process.env.KAFKA_CONSUMER_GROUP || 'llm-obs-worker-group';

// How many copies of each event Kafka keeps, on different brokers, and how many must be saved
// before a write is confirmed. 1 and 1 suit one broker on one machine; production uses 3 and 2,
// so one broker can be lost without losing events.
// Partitions are the trace topic's lanes: each is read by one worker at a time, so the number of
// partitions is how many workers can share the work.
export function topicSettings(env: NodeJS.ProcessEnv = process.env) {
    const whole = (name: string, fallback: number) => {
        const raw = env[name];
        if (raw === undefined || raw === '') return fallback;
        const value = Number(raw);
        if (!Number.isInteger(value) || value < 1) throw new Error(`${name} must be a whole number, 1 or more`);
        return value;
    };
    const replicationFactor = whole('KAFKA_REPLICATION_FACTOR', 1);
    const minInsyncReplicas = whole('KAFKA_MIN_INSYNC_REPLICAS', replicationFactor >= 3 ? 2 : 1);
    if (minInsyncReplicas > replicationFactor) {
        throw new Error('KAFKA_MIN_INSYNC_REPLICAS cannot be more than KAFKA_REPLICATION_FACTOR');
    }
    const partitions = whole('KAFKA_PARTITIONS', 6);
    return { replicationFactor, minInsyncReplicas, partitions };
}

// Wait until every in-sync copy has the event before Kafka confirms it. Already the library's
// default; set so it is not lowered by accident.
export const ACKS_ALL = -1;

export const kafka = new Kafka({ clientId: 'llm-obs-worker', brokers });

// A client that only logs errors, for commands whose output a person reads
export const quietKafka = () => new Kafka({ clientId: 'llm-obs-dead-letters', brokers, logLevel: logLevel.ERROR });

// The topics' details once every partition has a leader. A topic just made takes a moment to
// reach every broker, and until then Kafka answers that it does not know it.
export async function topicsMetadata(admin: Admin, names: string[], timeoutMs = 30_000) {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
        try {
            const { topics } = await admin.fetchTopicMetadata({ topics: names });
            if (topics.every((t) => t.partitions.length > 0 && t.partitions.every((p) => p.leader >= 0))) return topics;
        } catch (err) {
            if (Date.now() > deadline) throw err;
        }
        if (Date.now() > deadline) throw new Error(`Kafka topics ${names.join(', ')} have no leader yet`);
        await new Promise((resolve) => setTimeout(resolve, 500));
    }
}

// Creates the trace and dead-letter topics with the copies asked for, and checks existing ones
export async function ensureTopics() {
    const { replicationFactor, minInsyncReplicas, partitions } = topicSettings();
    const admin = kafka.admin();
    await admin.connect();
    try {
        const existing = await admin.listTopics();
        const missing = [topic, deadLetterTopic].filter((t) => !existing.includes(t));
        if (missing.length > 0) {
            // Not waiting for leaders here: with several brokers that check can fail while the new
            // topic is still reaching them. topicsMetadata() below waits for it instead.
            await admin.createTopics({
                waitForLeaders: false,
                topics: missing.map((t) => ({
                    topic: t,
                    // Dead letters are few, and are read back by one replay command
                    numPartitions: t === topic ? partitions : 1,
                    replicationFactor,
                    configEntries: [{ name: 'min.insync.replicas', value: String(minInsyncReplicas) }],
                })),
            });
            log.info(
                `Created Kafka topics: ${missing.join(', ')} (${replicationFactor} copies, ${minInsyncReplicas} needed to confirm; ` +
                    `${partitions} partitions for "${topic}")`
            );
        }

        // A topic made before a setting changed keeps its copies and partitions. Kafka cannot add
        // copies by itself, and partitions are left for a person to add: see docs/kafka.md.
        for (const t of await topicsMetadata(admin, [topic, deadLetterTopic])) {
            if (t.name === topic && t.partitions.length < partitions) {
                log.warn(
                    `Kafka topic "${t.name}" has ${t.partitions.length} partition${t.partitions.length === 1 ? '' : 's'}, not ${partitions}, ` +
                        `so at most ${t.partitions.length} worker${t.partitions.length === 1 ? '' : 's'} can read it. Add partitions as docs/kafka.md shows.`
                );
            }
            const copies = Math.min(...t.partitions.map((p) => p.replicas.length));
            if (copies < replicationFactor) {
                log.warn(
                    `Kafka topic "${t.name}" keeps ${copies} cop${copies === 1 ? 'y' : 'ies'} of each event, not ${replicationFactor}. ` +
                        'Add copies with kafka-reassign-partitions.sh (see docs/kafka.md).'
                );
            }
        }
    } finally {
        await admin.disconnect();
    }
}

// The headers a dead letter carries, so it can be understood and replayed later
export const HEADER = {
    error: 'tracelens-error',
    stage: 'tracelens-stage',
    sourceTopic: 'tracelens-source-topic',
    sourcePartition: 'tracelens-source-partition',
    sourceOffset: 'tracelens-source-offset',
    failedAt: 'tracelens-failed-at',
    // From the ingest API, kept so a dead letter still names the request it came with
    requestId: REQUEST_ID_HEADER,
} as const;

// Sends failed events to the dead-letter topic unchanged, with why they failed in the headers.
// The original Kafka time is kept, since the worker uses it for events that have no timestamp.
export async function sendDeadLetters(producer: Producer, partition: number, letters: DeadLetter[]) {
    const failedAt = new Date().toISOString();
    await producer.send({
        topic: deadLetterTopic,
        acks: ACKS_ALL,
        messages: letters.map(({ message, stage, error }) => ({
            key: message.key,
            value: message.value,
            timestamp: message.timestamp,
            headers: {
                ...(requestIdOf(message) ? { [HEADER.requestId]: requestIdOf(message) } : {}),
                [HEADER.error]: error,
                [HEADER.stage]: stage,
                [HEADER.sourceTopic]: topic,
                [HEADER.sourcePartition]: String(partition),
                [HEADER.sourceOffset]: message.offset,
                [HEADER.failedAt]: failedAt,
            },
        })),
    });
}

export const newProducer = (client: Kafka = kafka) => client.producer({ createPartitioner: Partitioners.DefaultPartitioner });
