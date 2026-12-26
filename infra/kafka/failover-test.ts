// Checks that losing a Kafka broker loses no events. Needs the 3-broker cluster:
//
//   docker compose -f infra/kafka/docker-compose.cluster.yml up -d
//   npm run kafka:failover-test
//
// It sends numbered events the way the ingest API does (acks=all), stops the broker that leads
// the topic halfway through, keeps sending, then reads the topic back and checks that every
// event Kafka confirmed is there. Last, it stops a second broker and checks that Kafka no longer
// confirms new events, so a sender knows they were not safely stored. Both brokers are started again at the end.
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';

const BROKERS = 'localhost:19092,localhost:29092,localhost:39092';
const TOPIC = `tracelens-failover-${Date.now()}`;
const SEND_FOR_MS = 20_000;
const STOP_LEADER_AFTER_MS = 6_000;

// The worker's own topic setup is used, with the cluster's settings
Object.assign(process.env, {
    KAFKA_BROKERS: BROKERS,
    KAFKA_TRACE_TOPIC: TOPIC,
    KAFKA_DEAD_LETTER_TOPIC: `${TOPIC}-dead-letter`,
    KAFKA_REPLICATION_FACTOR: '3',
    KAFKA_MIN_INSYNC_REPLICAS: '2',
});

const docker = (...args: string[]) => execFileSync('docker', args, { encoding: 'utf8' }).trim();
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const container = (nodeId: number) => `llm-obs-kafka-${nodeId}`;

async function main() {
    const { ensureTopics, ACKS_ALL, newProducer } = await import('../../apps/worker/src/kafka');
    const { Kafka, logLevel } = await import('kafkajs');
    const kafka = new Kafka({ clientId: 'tracelens-failover-test', brokers: BROKERS.split(','), logLevel: logLevel.NOTHING });

    await ensureTopics();
    const admin = kafka.admin();
    await admin.connect();
    // A new topic takes a moment to reach every broker
    let meta: Awaited<ReturnType<typeof admin.fetchTopicMetadata>>['topics'][number] | undefined;
    for (let tries = 0; ; tries++) {
        try {
            [meta] = (await admin.fetchTopicMetadata({ topics: [TOPIC] })).topics;
            if (meta.partitions[0]?.isr.length === 3) break;
        } catch (err) {
            if (tries >= 20) throw err;
        }
        if (tries >= 20) break;
        await sleep(500);
    }
    if (!meta) throw new Error('Could not read the topic');
    const { leader, replicas, isr } = meta.partitions[0];
    const configs = await admin.describeConfigs({
        includeSynonyms: false,
        resources: [{ type: 2, name: TOPIC, configNames: ['min.insync.replicas'] }],
    });
    const minIsr = configs.resources[0].configEntries[0]?.configValue;
    console.log(`Topic ${TOPIC}: copies on brokers ${replicas.join(', ')}, in sync ${isr.join(', ')}, min.insync.replicas ${minIsr}, leader ${leader}`);
    if (replicas.length !== 3 || minIsr !== '2') throw new Error('The topic was not made with 3 copies and min.insync.replicas 2');

    const producer = newProducer(kafka);
    await producer.connect();
    const confirmed = new Set<number>();
    let failed = 0;
    let stopped: number[] = [];

    try {
        // Send numbered events, a few at a time, as the ingest API does
        const start = Date.now();
        let n = 0;
        let leaderStopped = false;
        while (Date.now() - start < SEND_FOR_MS) {
            if (!leaderStopped && Date.now() - start > STOP_LEADER_AFTER_MS) {
                docker('stop', '-t', '0', container(leader));
                stopped.push(leader);
                leaderStopped = true;
                console.log(`Stopped broker ${leader}, the topic's leader, after ${confirmed.size} confirmed events`);
            }
            const batch = [n, n + 1, n + 2, n + 3, n + 4];
            n += batch.length;
            try {
                await producer.send({ topic: TOPIC, acks: ACKS_ALL, messages: batch.map((i) => ({ key: String(i), value: String(i) })) });
                batch.forEach((i) => confirmed.add(i));
            } catch {
                failed += batch.length; // Not confirmed: the ingest API would answer 500 and the SDK would send it again
            }
            await sleep(20);
        }
        const [after] = (await admin.fetchTopicMetadata({ topics: [TOPIC] })).topics;
        console.log(`Sent for ${SEND_FOR_MS / 1000}s: ${confirmed.size} confirmed, ${failed} not confirmed. New leader: broker ${after.partitions[0].leader}`);

        // Read everything back
        const received = new Set<number>();
        const groupId = `tracelens-failover-${randomUUID()}`;
        const consumer = kafka.consumer({ groupId });
        await consumer.connect();
        await consumer.subscribe({ topic: TOPIC, fromBeginning: true });
        const high = Number((await admin.fetchTopicOffsets(TOPIC))[0].high);
        await new Promise<void>((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error('Timed out reading the topic back')), 60_000);
            consumer
                .run({
                    eachMessage: async ({ message }) => {
                        received.add(Number(message.value));
                        if (Number(message.offset) + 1 >= high) {
                            clearTimeout(timer);
                            resolve();
                        }
                    },
                })
                .catch(reject);
        });
        await consumer.disconnect();
        await admin.deleteGroups([groupId]).catch(() => {});

        const missing = [...confirmed].filter((i) => !received.has(i));
        console.log(`Read back ${received.size} events. Confirmed but missing: ${missing.length}`);
        if (missing.length > 0) throw new Error(`Lost ${missing.length} confirmed events, such as ${missing.slice(0, 5).join(', ')}`);
        if (confirmed.size === 0) throw new Error('No events were confirmed');

        // With only one broker left, Kafka must not confirm new events: one copy is not safe
        const second = [1, 2, 3].find((id) => !stopped.includes(id) && id !== after.partitions[0].leader)!;
        docker('stop', '-t', '0', container(second));
        stopped.push(second);
        await sleep(3_000);
        let unconfirmed = false;
        try {
            await producer.send({ topic: TOPIC, acks: ACKS_ALL, timeout: 5_000, messages: [{ value: 'one copy only' }] });
        } catch (err) {
            unconfirmed = true;
            console.log(`With brokers ${stopped.join(' and ')} stopped, Kafka did not confirm the event (${(err as Error).message.split('\n')[0]})`);
        }
        if (!unconfirmed) throw new Error('Kafka confirmed an event with only one copy');

        console.log('\nPASSED: losing one broker lost no confirmed events, and with two lost Kafka confirmed nothing new.');
    } finally {
        await producer.disconnect().catch(() => {});
        for (const id of stopped) docker('start', container(id));
        if (stopped.length) console.log(`Started brokers ${stopped.join(', ')} again`);
        // The restarted brokers take a moment to come back before the test topics can be deleted
        for (let tries = 1; ; tries++) {
            try {
                await admin.deleteTopics({ topics: [TOPIC, `${TOPIC}-dead-letter`], timeout: 10_000 });
                break;
            } catch (err) {
                if (tries >= 10) {
                    console.warn(`Could not delete the test topics ${TOPIC}*: ${(err as Error).message}`);
                    break;
                }
                await sleep(3_000);
            }
        }
        await admin.disconnect();
        stopped = [];
    }
}

main().catch((err) => {
    console.error(`\nFAILED: ${err instanceof Error ? err.message : err}`);
    if (process.env.DEBUG_FAILOVER) console.error(err);
    process.exit(1);
});
