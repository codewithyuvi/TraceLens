// Checks that two workers share the traces topic, and that no trace's events are split between
// them or read out of order. Runs against the normal local Kafka:
//
//   npm run infra:up
//   npm run kafka:partitions-test
//
// The topic is created with the worker's own code and filled with the ingest API's own code,
// on a throwaway topic that is deleted at the end.
import { randomUUID } from 'node:crypto';

const TOPIC = `tracelens-partitions-${Date.now()}`;
const PARTITIONS = 6;
const TRACES = 300;
const STEPS_PER_TRACE = 4;

Object.assign(process.env, {
    KAFKA_BROKERS: process.env.KAFKA_BROKERS || 'localhost:9092',
    KAFKA_TRACE_TOPIC: TOPIC,
    KAFKA_DEAD_LETTER_TOPIC: `${TOPIC}-dead-letter`,
    KAFKA_PARTITIONS: String(PARTITIONS),
    KAFKA_REPLICATION_FACTOR: '1',
    KAFKA_MIN_INSYNC_REPLICAS: '',
});

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

type Seen = { worker: string; partition: number; traceId: string; seq: number };

async function main() {
    const { ensureTopics, topicsMetadata } = await import('../../apps/worker/src/kafka');
    const { publishEvents, disconnectKafka } = await import('../../apps/ingest-api/src/kafka');
    const { Kafka, logLevel } = await import('kafkajs');
    const kafka = new Kafka({ clientId: 'tracelens-partitions-test', brokers: process.env.KAFKA_BROKERS!.split(','), logLevel: logLevel.NOTHING });

    await ensureTopics();
    const admin = kafka.admin();
    await admin.connect();
    const [meta] = await topicsMetadata(admin, [TOPIC]);
    console.log(`Topic ${TOPIC}: ${meta.partitions.length} partitions`);
    if (meta.partitions.length !== PARTITIONS) throw new Error(`Expected ${PARTITIONS} partitions`);

    // Two workers in one group, as two copies of the worker would be
    const groupId = `tracelens-partitions-${randomUUID()}`;
    const seen: Seen[] = [];
    const assigned = new Map<string, number[]>();
    const workers = ['worker A', 'worker B'].map((name) => {
        const consumer = kafka.consumer({ groupId });
        consumer.on(consumer.events.GROUP_JOIN, (e) => assigned.set(name, e.payload.memberAssignment[TOPIC] ?? []));
        return { name, consumer };
    });

    try {
        for (const { name, consumer } of workers) {
            await consumer.connect();
            await consumer.subscribe({ topic: TOPIC, fromBeginning: true });
            await consumer.run({
                eachBatch: async ({ batch }) => {
                    for (const m of batch.messages) {
                        const { data } = JSON.parse(m.value!.toString());
                        seen.push({ worker: name, partition: batch.partition, traceId: data.traceId, seq: data.metadata.seq });
                    }
                },
            });
        }

        // Wait until the two have split the partitions between them
        const deadline = Date.now() + 60_000;
        for (;;) {
            const counts = workers.map((w) => assigned.get(w.name)?.length ?? 0);
            if (counts.every((c) => c > 0) && counts.reduce((a, b) => a + b, 0) === PARTITIONS) break;
            if (Date.now() > deadline) throw new Error(`The workers did not share the partitions: ${counts.join(' and ')}`);
            await sleep(500);
        }
        for (const w of workers) console.log(`${w.name} reads partitions ${assigned.get(w.name)!.sort().join(', ')}`);

        // Send traces the way the ingest API does: each a trace event and its steps, numbered in
        // the order they were sent, in requests that mix several traces
        const traceIds = Array.from({ length: TRACES }, () => randomUUID());
        const events = traceIds.flatMap((traceId) =>
            Array.from({ length: STEPS_PER_TRACE + 1 }, (_, seq) =>
                seq === 0
                    ? { kind: 'trace', data: { traceId, name: 't', metadata: { seq } } }
                    : { kind: 'observation', data: { traceId, spanId: `${traceId}-${seq}`, name: 's', metadata: { seq } } }
            )
        );
        // Shuffled by trace, so each request holds steps of many traces, while one trace's own
        // events keep their order
        const byRequest: (typeof events)[] = [[], [], [], [], []];
        events.forEach((e, i) => byRequest[Math.floor(i / (STEPS_PER_TRACE + 1)) % byRequest.length].push(e));
        for (const request of byRequest) await publishEvents('partitions-test', request);
        console.log(`Sent ${events.length} events for ${TRACES} traces in ${byRequest.length} requests`);

        while (seen.length < events.length) {
            if (Date.now() > deadline + 60_000) throw new Error(`Only ${seen.length} of ${events.length} events arrived`);
            await sleep(200);
        }

        // Checks
        const byWorker = new Map<string, number>();
        const byTrace = new Map<string, Seen[]>();
        for (const s of seen) {
            byWorker.set(s.worker, (byWorker.get(s.worker) ?? 0) + 1);
            byTrace.set(s.traceId, [...(byTrace.get(s.traceId) ?? []), s]);
        }
        for (const [name, count] of byWorker) console.log(`${name} read ${count} events`);
        if (byWorker.size !== 2) throw new Error('Only one worker read events');

        let split = 0;
        let outOfOrder = 0;
        for (const [, list] of byTrace) {
            if (new Set(list.map((s) => `${s.worker}/${s.partition}`)).size !== 1) split++;
            if (list.some((s, i) => s.seq !== i)) outOfOrder++;
        }
        console.log(`Traces split over partitions or workers: ${split}. Traces read out of order: ${outOfOrder}. Events read: ${seen.length}`);
        if (byTrace.size !== TRACES || seen.length !== events.length) throw new Error('Some events were missing or read twice');
        if (split > 0 || outOfOrder > 0) throw new Error('Some traces were split or reordered');

        console.log("\nPASSED: two workers shared the load, and every trace's events stayed on one partition, in order.");
    } finally {
        for (const { consumer } of workers) await consumer.disconnect().catch(() => {});
        await disconnectKafka().catch(() => {});
        await admin.deleteGroups([groupId]).catch(() => {});
        await admin.deleteTopics({ topics: [TOPIC, `${TOPIC}-dead-letter`] }).catch((err) => console.warn(`Could not delete ${TOPIC}: ${err.message}`));
        await admin.disconnect();
    }
}

main().catch((err) => {
    console.error(`\nFAILED: ${err instanceof Error ? err.message : err}`);
    process.exit(1);
});
