// Health checks: a stopped database makes them fail, and recovery makes them pass. Starts its own
// web app, worker and ingest API, which reach Postgres and ClickHouse through relays in this test:
// closing a relay is the database stopping, opening it again is the database coming back.
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import net from 'node:net';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { Kafka, logLevel } from 'kafkajs';
import { waitFor } from './helpers';

const ROOT = path.resolve('../..');

// Passes connections through to a real server, until closed
class Relay {
    port = 0;
    private server: net.Server | null = null;
    private sockets = new Set<net.Socket>();
    constructor(private target: { host: string; port: number }) {}

    async open() {
        this.server = net.createServer((client) => {
            const upstream = net.connect(this.target.port, this.target.host);
            for (const socket of [client, upstream]) {
                this.sockets.add(socket);
                socket.on('close', () => this.sockets.delete(socket));
                socket.on('error', () => {
                    client.destroy();
                    upstream.destroy();
                });
            }
            client.pipe(upstream).pipe(client);
        });
        await new Promise<void>((resolve) => this.server!.listen(this.port, '127.0.0.1', resolve));
        this.port = (this.server.address() as net.AddressInfo).port;
    }

    async close() {
        for (const socket of this.sockets) socket.destroy();
        await new Promise<void>((resolve) => (this.server ? this.server.close(() => resolve()) : resolve()));
        this.server = null;
    }
}

const pgUrl = new URL(process.env.DATABASE_URL!);
const chUrl = new URL(process.env.CLICKHOUSE_URL || 'http://localhost:8124');
const postgres = new Relay({ host: pgUrl.hostname === 'localhost' ? '127.0.0.1' : pgUrl.hostname, port: Number(pgUrl.port || 5432) });
const clickhouse = new Relay({ host: chUrl.hostname === 'localhost' ? '127.0.0.1' : chUrl.hostname, port: Number(chUrl.port || 8123) });

const WEB = 'http://localhost:3014';
const WORKER = 'http://localhost:4012';
const INGEST = 'http://localhost:4105';
const name = `tl-health-test-${crypto.randomBytes(4).toString('hex')}`;
const children: ChildProcess[] = [];

function start(cwd: string, args: string[], env: Record<string, string>) {
    const pg = new URL(process.env.DATABASE_URL!);
    pg.hostname = '127.0.0.1';
    pg.port = String(postgres.port);
    const child = spawn(process.execPath, args, {
        cwd: path.join(ROOT, cwd),
        env: { ...process.env, DATABASE_URL: pg.toString(), CLICKHOUSE_URL: `http://127.0.0.1:${clickhouse.port}`, ...env },
        stdio: 'ignore',
    });
    children.push(child);
}

async function health(url: string) {
    const started = Date.now();
    const res = await fetch(url);
    return { status: res.status, body: await res.json(), ms: Date.now() - started };
}
// Waits until the health check gives this status
const becomes = (url: string, status: number) =>
    waitFor(async () => {
        const h = await health(url).catch(() => null);
        return h?.status === status ? h : null;
    }, `${url} to answer ${status}`, 60_000);

describe('health checks', () => {
    before(async () => {
        await postgres.open();
        await clickhouse.open();
        start('apps/web', ['../../node_modules/next/dist/bin/next', 'start', '-p', '3014'], {});
        // Its own topic and consumer group, so it takes no events from the main worker
        start('apps/worker', ['--import', 'tsx', 'src/index.ts'], {
            WORKER_HEALTH_PORT: '4012',
            KAFKA_TRACE_TOPIC: name,
            KAFKA_CONSUMER_GROUP: name,
        });
        start('apps/ingest-api', ['--import', 'tsx', 'src/index.ts'], { INGEST_PORT: '4105', REDIS_URL: '' });
    });

    after(async () => {
        for (const child of children) child.kill();
        await postgres.close();
        await clickhouse.close();
        const admin = new Kafka({ clientId: 'health-test-cleanup', brokers: (process.env.KAFKA_BROKERS || '127.0.0.1:9092').split(','), logLevel: logLevel.NOTHING }).admin();
        await admin.connect();
        await admin.deleteTopics({ topics: [name, `${name}-dead-letter`] }).catch(() => {});
        await admin.disconnect();
    });

    test('all pass while everything runs', async () => {
        assert.deepEqual((await becomes(`${WEB}/api/health`, 200)).body, { status: 'ok', service: 'web', postgres: 'ok', clickhouse: 'ok' });
        assert.deepEqual((await becomes(`${WORKER}/health`, 200)).body, { status: 'ok', service: 'worker', kafka: 'ok', clickhouse: 'ok' });
        assert.deepEqual((await becomes(`${INGEST}/health`, 200)).body, { status: 'ok', service: 'ingest-api', postgres: 'ok', kafka: 'ok', redis: 'not set' });
        assert.equal((await fetch(`${WORKER}/other`)).status, 404);
    });

    test('Postgres stopping fails the web app and ingest API, and they pass again once it is back', async () => {
        await postgres.close();
        const web = await becomes(`${WEB}/api/health`, 503);
        assert.deepEqual(web.body, { status: 'down', service: 'web', postgres: 'unreachable', clickhouse: 'ok' });
        assert.ok(web.ms < 5000, `answered in ${web.ms} ms`);
        assert.equal((await becomes(`${INGEST}/health`, 503)).body.postgres, 'unreachable');
        // The worker does not need Postgres to save events
        assert.equal((await health(`${WORKER}/health`)).status, 200);

        await postgres.open();
        await becomes(`${WEB}/api/health`, 200);
        await becomes(`${INGEST}/health`, 200);
    });

    test('ClickHouse stopping fails the web app and worker, and they pass again once it is back', async () => {
        await clickhouse.close();
        const worker = await becomes(`${WORKER}/health`, 503);
        assert.deepEqual(worker.body, { status: 'down', service: 'worker', kafka: 'ok', clickhouse: 'unreachable' });
        assert.ok(worker.ms < 5000, `answered in ${worker.ms} ms`);
        assert.equal((await becomes(`${WEB}/api/health`, 503)).body.clickhouse, 'unreachable');
        assert.equal((await health(`${INGEST}/health`)).status, 200);

        await clickhouse.open();
        await becomes(`${WORKER}/health`, 200);
        await becomes(`${WEB}/api/health`, 200);
    });
});
