import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import express from 'express';
import { countEvents, countKafkaFailure, countRequests, registry } from './metrics';

async function value(name: string, labels: Record<string, string> = {}) {
    for (const metric of await registry.getMetricsAsJSON()) {
        for (const v of metric.values as { value: number; labels: Record<string, string | number>; metricName?: string }[]) {
            if ((v.metricName ?? metric.name) !== name) continue;
            if (Object.entries(labels).every(([k, want]) => String(v.labels[k]) === want)) return v.value;
        }
    }
    return 0;
}

// A small app shaped like the ingest API, with the request counter in front
async function withApp(run: (base: string) => Promise<void>) {
    const app = express();
    app.use(countRequests);
    app.use('/v1', (req, res, next) => (req.header('x-flood') ? res.status(429).end() : next()));
    app.get('/health', (_req, res) => res.json({ status: 'ok' }));
    app.get('/v1/prompts/:name', (req, res) => {
        if (req.params.name === 'missing') res.status(404).end();
        else res.json({ prompt: req.params.name });
    });
    const server = app.listen(0);
    await new Promise((resolve) => server.once('listening', resolve));
    try {
        await run(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
    } finally {
        server.close();
    }
}

// Counts are written when the response finishes, just after the client has it
const settle = () => new Promise((resolve) => setTimeout(resolve, 50));

test('counts requests by route pattern and status, so each prompt name is not its own series', async () => {
    const ok = await value('tracelens_ingest_requests_total', { route: '/v1/prompts/:name', status: '200' });
    const missing = await value('tracelens_ingest_requests_total', { route: '/v1/prompts/:name', status: '404' });
    const timed = await value('tracelens_ingest_request_duration_seconds_count', { route: '/v1/prompts/:name' });

    await withApp(async (base) => {
        await fetch(`${base}/v1/prompts/greeting`);
        await fetch(`${base}/v1/prompts/summary`);
        await fetch(`${base}/v1/prompts/missing`);
    });
    await settle();

    assert.equal(await value('tracelens_ingest_requests_total', { route: '/v1/prompts/:name', status: '200' }), ok + 2);
    assert.equal(await value('tracelens_ingest_requests_total', { route: '/v1/prompts/:name', status: '404' }), missing + 1);
    assert.equal(await value('tracelens_ingest_request_duration_seconds_count', { route: '/v1/prompts/:name' }), timed + 3);
    assert.doesNotMatch(await registry.metrics(), /greeting|summary/);
});

test('requests that match no route, or are turned away first, count as "other"', async () => {
    const before = await value('tracelens_ingest_requests_total', { route: 'other', status: '429' });
    const unknown = await value('tracelens_ingest_requests_total', { route: 'other', status: '404' });

    await withApp(async (base) => {
        await fetch(`${base}/v1/prompts/greeting`, { headers: { 'x-flood': '1' } });
        await fetch(`${base}/no/such/page/12345`);
    });
    await settle();

    assert.equal(await value('tracelens_ingest_requests_total', { route: 'other', status: '429' }), before + 1);
    assert.equal(await value('tracelens_ingest_requests_total', { route: 'other', status: '404' }), unknown + 1);
    assert.doesNotMatch(await registry.metrics(), /12345/);
});

test('health checks and metrics reads are not counted as traffic', async () => {
    await withApp(async (base) => {
        await fetch(`${base}/health`);
    });
    await settle();
    assert.doesNotMatch(await registry.metrics(), /route="\/health"/);
});

test('counts the events queued and the times Kafka could not take them', async () => {
    const sdk = await value('tracelens_ingest_events_total', { source: 'sdk' });
    const otel = await value('tracelens_ingest_events_total', { source: 'otel' });
    const failed = await value('tracelens_ingest_kafka_failures_total');

    countEvents('sdk', 3);
    countEvents('otel', 7);
    countKafkaFailure();

    assert.equal(await value('tracelens_ingest_events_total', { source: 'sdk' }), sdk + 3);
    assert.equal(await value('tracelens_ingest_events_total', { source: 'otel' }), otel + 7);
    assert.equal(await value('tracelens_ingest_kafka_failures_total'), failed + 1);
});
