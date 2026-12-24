import { Kafka, Partitioners, logLevel, type Producer } from 'kafkajs';
import type { DeadLetter } from './batch';

export const brokers = (process.env.KAFKA_BROKERS || '127.0.0.1:9092').split(',');
export const topic = process.env.KAFKA_TRACE_TOPIC || 'llm-traces';
// Events the worker could not read or save wait here until they are replayed
export const deadLetterTopic = process.env.KAFKA_DEAD_LETTER_TOPIC || `${topic}-dead-letter`;

export const kafka = new Kafka({ clientId: 'llm-obs-worker', brokers });

// A client that only logs errors, for commands whose output a person reads
export const quietKafka = () => new Kafka({ clientId: 'llm-obs-dead-letters', brokers, logLevel: logLevel.ERROR });

export async function ensureTopics() {
    const admin = kafka.admin();
    await admin.connect();
    try {
        const existing = await admin.listTopics();
        const missing = [topic, deadLetterTopic].filter((t) => !existing.includes(t));
        if (missing.length > 0) {
            await admin.createTopics({
                topics: missing.map((t) => ({ topic: t, numPartitions: 1, replicationFactor: 1 })),
            });
            console.log(`[worker] Created Kafka topics: ${missing.join(', ')}`);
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
} as const;

// Sends failed events to the dead-letter topic unchanged, with why they failed in the headers.
// The original Kafka time is kept, since the worker uses it for events that have no timestamp.
export async function sendDeadLetters(producer: Producer, partition: number, letters: DeadLetter[]) {
    const failedAt = new Date().toISOString();
    await producer.send({
        topic: deadLetterTopic,
        messages: letters.map(({ message, stage, error }) => ({
            key: message.key,
            value: message.value,
            timestamp: message.timestamp,
            headers: {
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
