import http from 'node:http';
import { Kafka, logLevel, type Consumer } from 'kafkajs';
import { healthReport, probe } from '@llm-obs/db';
import { clickhouse } from './clickhouse';
import { brokers } from './kafka';

// GET http://localhost:4001/health: 200 when the worker is reading from Kafka and can reach
// ClickHouse, 503 when not. For Docker and monitoring; the worker serves nothing else.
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

async function brokerAnswers() {
    connected ??= admin.connect();
    try {
        await connected;
        await admin.describeCluster();
    } catch (err) {
        // Start afresh next time, once the broker is back
        connected = null;
        await admin.disconnect().catch(() => {});
        throw err;
    }
}

export function startHealthServer(consumer: Consumer, port = HEALTH_PORT) {
    // 'ok' once the consumer has joined its group and been given partitions
    let consumerState = 'starting';
    consumer.on(consumer.events.GROUP_JOIN, () => {
        consumerState = 'ok';
    });
    consumer.on(consumer.events.CRASH, (event) => {
        consumerState = event.payload.restart ? 'restarting' : 'stopped';
    });
    consumer.on(consumer.events.STOP, () => {
        consumerState = 'stopped';
    });

    const server = http.createServer(async (req, res) => {
        if (req.method !== 'GET' || req.url?.split('?')[0] !== '/health') {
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
    server.on('error', (err) => console.error(`[worker] The health check could not use port ${port}: ${err.message}`));
    server.listen(port, () => console.log(`[worker] Health check on http://localhost:${port}/health`));
    return server;
}
