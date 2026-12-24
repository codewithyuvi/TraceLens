import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import path from 'node:path';
import { after, describe, test } from 'node:test';
import { Kafka, Partitioners, logLevel, type KafkaMessage } from 'kafkajs';
import { countRows, newAccount, newProject, traceEvents, useTestAccounts, waitFor } from './helpers';

useTestAccounts();

const traceTopic = process.env.KAFKA_TRACE_TOPIC || 'llm-traces';
const deadLetterTopic = process.env.KAFKA_DEAD_LETTER_TOPIC || `${traceTopic}-dead-letter`;
const kafka = new Kafka({
    clientId: 'tracelens-tests',
    brokers: (process.env.KAFKA_BROKERS || '127.0.0.1:9092').split(','),
    logLevel: logLevel.ERROR,
});
const admin = kafka.admin();
after(() => admin.disconnect());

// Where the dead-letter topic ends now, so a test reads only what arrives after
async function ends() {
    await admin.connect();
    return admin.fetchTopicOffsets(deadLetterTopic);
}

// The dead letters after `from` whose event belongs to the project
async function deadLettersOf(projectId: string, from: Awaited<ReturnType<typeof ends>>) {
    const groupId = `tracelens-tests-${crypto.randomUUID()}`;
    const consumer = kafka.consumer({ groupId });
    const found: KafkaMessage[] = [];
    await consumer.connect();
    try {
        await consumer.subscribe({ topic: deadLetterTopic, fromBeginning: true });
        const now = await ends();
        const left = new Set(now.filter((o, i) => BigInt(o.high) > BigInt(from[i].high)).map((o) => o.partition));
        if (left.size === 0) return found;
        await new Promise<void>((resolve, reject) => {
            consumer
                .run({
                    autoCommit: false,
                    eachMessage: async ({ partition, message }) => {
                        if (message.value?.toString().includes(projectId)) found.push(message);
                        if (BigInt(message.offset) + 1n >= BigInt(now.find((o) => o.partition === partition)!.high)) {
                            left.delete(partition);
                            if (left.size === 0) resolve();
                        }
                    },
                })
                .catch(reject);
            for (const o of from) consumer.seek({ topic: deadLetterTopic, partition: o.partition, offset: o.high });
        });
    } finally {
        await consumer.disconnect();
        await admin.deleteGroups([groupId]).catch(() => {});
    }
    return found;
}

// Puts messages straight on a topic, past the ingest API's checks
async function produce(topic: string, messages: { key: string; value: string; headers?: Record<string, string> }[]) {
    const producer = kafka.producer({ createPartitioner: Partitioners.DefaultPartitioner });
    await producer.connect();
    try {
        await producer.send({ topic, messages });
    } finally {
        await producer.disconnect();
    }
}

const header = (m: KafkaMessage, name: string) => m.headers?.[name]?.toString();

// Runs the worker's dead-letters command and returns what it printed
function deadLettersCommand(...args: string[]) {
    return execFileSync(process.execPath, ['--env-file=../../.env', '--disable-warning=TimeoutNegativeWarning', '--import', 'tsx', 'src/dead-letters.ts', ...args], {
        cwd: path.resolve(process.cwd(), '../worker'),
        encoding: 'utf8',
    });
}

describe('events the worker cannot read or save', () => {
    test('go to the dead-letter topic while the rest of the batch is saved', async () => {
        const account = await newAccount();
        const { id } = await newProject(account);
        const from = await ends();

        const good = traceEvents({ name: 'good', model: 'gpt-4o-mini', promptTokens: 10, completionTokens: 5 });
        const unreadable = { kind: 'trace', data: { traceId: crypto.randomUUID(), name: 'bad', timestamp: 'not a date' } };
        // A date ClickHouse cannot store, so it refuses the row
        const refused = { kind: 'trace', data: { traceId: crypto.randomUUID(), name: 'bad', timestamp: '+010000-01-01T00:00:00.000Z' } };
        // The ingest API refuses such events now, but an older client or a bug could still let one through
        await produce(
            traceTopic,
            [good.events[0], unreadable, refused, good.events[1]].map((event: any) => ({
                key: event.data.traceId,
                value: JSON.stringify({ projectId: id, ...event }),
            }))
        );

        await waitFor(async () => (await countRows('traces', id)) === 1 && (await countRows('observations', id)) === 1, 'the good trace');
        const letters = await waitFor(async () => {
            const found = await deadLettersOf(id, from);
            return found.length === 2 && found;
        }, 'both bad events in the dead-letter topic');

        const byTrace = new Map(letters.map((m) => [JSON.parse(m.value!.toString()).data.traceId, m]));
        const read = byTrace.get(unreadable.data.traceId)!;
        assert.equal(header(read, 'tracelens-stage'), 'read');
        assert.match(header(read, 'tracelens-error')!, /Not a date/);
        const save = byTrace.get(refused.data.traceId)!;
        assert.equal(header(save, 'tracelens-stage'), 'save');
        assert.match(header(save, 'tracelens-error')!, /parse/i);
        // The good trace is the only one saved
        assert.equal(await countRows('traces', id), 1);
    });

    test('are saved when replayed once the cause is fixed', async () => {
        const account = await newAccount();
        const { id } = await newProject(account);

        // Leaves earlier dead letters out of this replay: they would only fail again
        const from = await ends();
        await admin.setOffsets({
            groupId: 'llm-obs-dead-letter-replay',
            topic: deadLetterTopic,
            partitions: from.map((o) => ({ partition: o.partition, offset: o.high })),
        });

        // A trace that could not be saved while ClickHouse was down
        const traceId = crypto.randomUUID();
        await produce(deadLetterTopic, [
            {
                key: traceId,
                value: JSON.stringify({ projectId: id, kind: 'trace', data: { traceId, name: 'replayed', timestamp: new Date().toISOString() } }),
                headers: { 'tracelens-stage': 'save', 'tracelens-error': 'connect ECONNREFUSED' },
            },
        ]);

        assert.match(deadLettersCommand('list'), /1 dead letter\(s\) waiting[\s\S]*ECONNREFUSED/);
        assert.match(deadLettersCommand('replay'), /Replayed 1 dead letter/);
        await waitFor(async () => (await countRows('traces', id)) === 1, 'the replayed trace');
        // Each dead letter is replayed once
        assert.match(deadLettersCommand('list'), /No dead letters waiting/);
    });
});
