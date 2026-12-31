// Shows or replays the events the worker could not read or save.
//
//   npm run dead-letters -w apps/worker            lists the ones not replayed yet
//   npm run dead-letters -w apps/worker -- replay  sends them back to the trace topic
//
// Replay once the cause is fixed: events that fail again come back to the dead-letter topic.
// The replay position is kept in the Kafka group "llm-obs-dead-letter-replay", so each dead
// letter is replayed once. Events replayed twice are saved once, as duplicates are dropped.
import { randomUUID } from 'node:crypto';
import type { KafkaMessage } from 'kafkajs';
import { quietKafka, topic, deadLetterTopic, newProducer, HEADER, ACKS_ALL } from './kafka';

const REPLAY_GROUP = 'llm-obs-dead-letter-replay';
const kafka = quietKafka();

type Letter = { partition: number; message: KafkaMessage };

const header = (m: KafkaMessage, name: string) => m.headers?.[name]?.toString() ?? '';

// Reads the dead letters after the replay position, up to the last one there now
async function pending(): Promise<{ letters: Letter[]; ends: Map<number, string> }> {
    const admin = kafka.admin();
    await admin.connect();
    try {
        if (!(await admin.listTopics()).includes(deadLetterTopic)) return { letters: [], ends: new Map() };

        const offsets = await admin.fetchTopicOffsets(deadLetterTopic);
        const [done] = await admin.fetchOffsets({ groupId: REPLAY_GROUP, topics: [deadLetterTopic] });
        const ends = new Map(offsets.map((o) => [o.partition, o.high]));
        const starts = new Map(
            offsets.map((o) => {
                const committed = done?.partitions.find((p) => p.partition === o.partition)?.offset ?? '-1';
                return [o.partition, BigInt(committed) >= 0n ? committed : o.low];
            })
        );
        const todo = offsets.filter((o) => BigInt(starts.get(o.partition)!) < BigInt(o.high));
        if (todo.length === 0) return { letters: [], ends };

        // A throwaway group reads them, so reading moves nothing for the replay group
        const groupId = `llm-obs-dead-letter-reader-${randomUUID()}`;
        const consumer = kafka.consumer({ groupId });
        const letters: Letter[] = [];
        await consumer.connect();
        try {
            await consumer.subscribe({ topic: deadLetterTopic, fromBeginning: true });
            const left = new Set(todo.map((o) => o.partition));
            await new Promise<void>((resolve, reject) => {
                const timer = setTimeout(() => reject(new Error('Timed out reading the dead-letter topic')), 60_000);
                consumer
                    .run({
                        autoCommit: false,
                        eachMessage: async ({ partition, message }) => {
                            const offset = BigInt(message.offset);
                            if (offset < BigInt(starts.get(partition)!) || offset >= BigInt(ends.get(partition)!)) return;
                            letters.push({ partition, message });
                            if (offset + 1n >= BigInt(ends.get(partition)!)) left.delete(partition);
                            if (left.size === 0) {
                                clearTimeout(timer);
                                resolve();
                            }
                        },
                    })
                    .catch(reject);
                for (const o of todo) {
                    consumer.seek({ topic: deadLetterTopic, partition: o.partition, offset: starts.get(o.partition)! });
                }
            });
        } finally {
            await consumer.disconnect();
            await admin.deleteGroups([groupId]).catch(() => {});
        }
        return { letters, ends };
    } finally {
        await admin.disconnect();
    }
}

function show(letters: Letter[]) {
    if (letters.length === 0) {
        console.log(`No dead letters waiting in "${deadLetterTopic}".`);
        return;
    }
    console.log(`${letters.length} dead letter(s) waiting in "${deadLetterTopic}":\n`);
    for (const { message: m } of letters.slice(-20)) {
        const value = m.value?.toString() ?? '(empty)';
        console.log(
            `- ${header(m, HEADER.failedAt)}  could not ${header(m, HEADER.stage)}: ${header(m, HEADER.error)}` +
                `${header(m, HEADER.requestId) ? `  (request ${header(m, HEADER.requestId)})` : ''}\n` +
                `  ${value.length > 150 ? `${value.slice(0, 150)}...` : value}`
        );
    }
    if (letters.length > 20) console.log(`\n(showing the last 20)`);
    console.log(`\nOnce the cause is fixed, replay them with: npm run dead-letters -w apps/worker -- replay`);
}

async function replay(letters: Letter[], ends: Map<number, string>) {
    if (letters.length === 0) {
        console.log(`No dead letters waiting in "${deadLetterTopic}".`);
        return;
    }
    // Empty events can never be saved, so they are skipped instead of failing again
    const sendable = letters.filter((l) => l.message.value && l.message.value.length > 0);
    const producer = newProducer(kafka);
    await producer.connect();
    try {
        for (let i = 0; i < sendable.length; i += 500) {
            await producer.send({
                topic,
                acks: ACKS_ALL,
                messages: sendable.slice(i, i + 500).map(({ message: m }) => ({
                    key: m.key,
                    value: m.value,
                    timestamp: m.timestamp,
                    // Still names the request it first came with, if it fails again
                    headers: header(m, HEADER.requestId) ? { [HEADER.requestId]: header(m, HEADER.requestId) } : undefined,
                })),
            });
        }
    } finally {
        await producer.disconnect();
    }

    // Moves the replay position past what was just sent
    const admin = kafka.admin();
    await admin.connect();
    try {
        await admin.setOffsets({
            groupId: REPLAY_GROUP,
            topic: deadLetterTopic,
            partitions: [...ends].map(([partition, offset]) => ({ partition, offset })),
        });
    } finally {
        await admin.disconnect();
    }
    const skipped = letters.length - sendable.length;
    console.log(
        `Replayed ${sendable.length} dead letter(s) to "${topic}"${skipped ? `, skipped ${skipped} empty one(s)` : ''}. ` +
            `The worker saves them now; any that fail again come back to "${deadLetterTopic}".`
    );
}

async function main() {
    const command = process.argv[2] ?? 'list';
    if (command !== 'list' && command !== 'replay') {
        console.error('Usage: npm run dead-letters -w apps/worker [-- list | -- replay]');
        process.exit(2);
    }
    const { letters, ends } = await pending();
    if (command === 'list') show(letters);
    else await replay(letters, ends);
}

main().catch((err) => {
    console.error('[dead-letters]', err instanceof Error ? err.message : err);
    process.exit(1);
});
