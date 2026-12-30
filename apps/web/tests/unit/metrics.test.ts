import assert from 'node:assert/strict';
import { test } from 'node:test';
import { metrics, timed } from '../../src/lib/metrics';

async function value(name: string, labels: Record<string, string> = {}) {
    for (const metric of await metrics.registry.getMetricsAsJSON()) {
        for (const v of metric.values as { value: number; labels: Record<string, string | number>; metricName?: string }[]) {
            if ((v.metricName ?? metric.name) !== name) continue;
            if (Object.entries(labels).every(([k, want]) => String(v.labels[k]) === want)) return v.value;
        }
    }
    return 0;
}

test('times each query by name and passes its answer on', async () => {
    const before = await value('tracelens_web_query_duration_seconds_count', { query: 'test-traces' });
    const getTraces = timed('test-traces', async (project: string, limit: number) => `${project}:${limit}`);

    assert.equal(await getTraces('p1', 50), 'p1:50');
    assert.equal(await value('tracelens_web_query_duration_seconds_count', { query: 'test-traces' }), before + 1);
});

test('counts the queries that fail, and still throws their error', async () => {
    const failed = await value('tracelens_web_query_failures_total', { query: 'test-overview' });
    const getOverview = timed('test-overview', async () => {
        throw new Error('ClickHouse is down');
    });

    await assert.rejects(getOverview(), /ClickHouse is down/);
    assert.equal(await value('tracelens_web_query_failures_total', { query: 'test-overview' }), failed + 1);
});

test('loading the module again reuses the same metrics, as Next.js does in development', async () => {
    const again = await import(`../../src/lib/metrics?again=${Date.now()}`);
    assert.equal(again.metrics, metrics);
});
