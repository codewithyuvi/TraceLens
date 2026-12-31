import http from 'node:http';
import { Kafka, logLevel, type Admin, type Consumer } from 'kafkajs';
import { healthReport, probe, createLogger } from '@llm-obs/db';
import { clickhouse } from './clickhouse';
import { brokers, consumerGroup, topic } from './kafka';
import { lagFrom } from './lag';
import { consumerReading, registry, setLagReader } from './metrics';

const log = createLogger('worker');

// GET http://localhost:4001/health: 200 when the worker is reading from Kafka and can reach
// ClickHouse, 503 when not. For Docker and monitoring.
// GET http://localhost:4001/metrics: the worker's numbers for Prometheus (docs/monitoring.md).
export const HEALTH_PORT = Number(process.env.WORKER_HEALTH_PORT || 4001);

// Its own Kafka client that gives up at once, so a check is quick and a stopped broker does not fill the log
const admin = new Kafka({
    clientId: 'llm-obs-worker-health',
    brokers,
    retry: { retries: 0 },
    connectionTimeout: 1500,
    requestTimeout: 1500,
    logLevel: logLevel.NOTHING,
}).admin();
let connected: Promise<void> | null = null;

// Runs one request on that client, connecting first
async function withAdmin<T>(request: (admin: Admin) => Promise<T>) {
    connected ??= admin.connect();
    try {
        await connected;
        return await request(admin);
    } catch (err) {
        // Start afresh next time, once the broker is back
        connected = null;
        await admin.disconnect().catch(() => {});
        throw err;
    }
}

const brokerAnswers = () => withAdmin((a) => a.describeCluster());

// Events waiting for this worker group, per partition, for the lag figure
const readLag = () =>
    withAdmin(async (a) => {
        const [ends, [group]] = await Promise.all([
            a.fetchTopicOffsets(topic),
            a.fetchOffsets({ groupId: consumerGroup, topics: [topic] }),
        ]);
        return lagFrom(ends, group?.partitions ?? []);
    });

export function startHealthServer(consumer: Consumer, port = HEALTH_PORT) {
    // 'ok' once the consumer has joined its group and been given partitions
    let consumerState = 'starting';
    const setState = (state: string) => {
        consumerState = state;
        consumerReading.set(state === 'ok' ? 1 : 0);
    };
    consumer.on(consumer.events.GROUP_JOIN, () => setState('ok'));
    consumer.on(consumer.events.CRASH, (event) => setState(event.payload.restart ? 'restarting' : 'stopped'));
    consumer.on(consumer.events.STOP, () => setState('stopped'));
    setLagReader(readLag);

    const server = http.createServer(async (req, res) => {
        const path = req.url?.split('?')[0];
        if (req.method === 'GET' && path === '/metrics') {
            res.writeHead(200, { 'Content-Type': registry.contentType }).end(await registry.metrics());
            return;
        }
        if (req.method !== 'GET' || path !== '/health') {
            res.writeHead(404, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: 'Not found' }));
            return;
        }
        const [broker, clickhouseState] = await Promise.all([
            probe(brokerAnswers),
            probe(async () => (await clickhouse.ping()).success),
        ]);
        const { code, body } = healthReport('worker', {
            kafka: consumerState === 'ok' ? broker : consumerState,
            clickhouse: clickhouseState,
        });
        res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify(body));
    });
    server.on('error', (err) => log.error(`The health check could not use port ${port}`, { err }));
    server.listen(port, () => log.info(`Health check on http://localhost:${port}/health`));
    return server;
}
