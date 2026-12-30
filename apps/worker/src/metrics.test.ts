import assert from 'node:assert/strict';
import { test } from 'node:test';
import { lagFrom } from './lag';
import { countBatch, registry, setLagReader, timedInsert } from './metrics';

// One figure from the worker's metrics, as Prometheus would read it
async function value(name: string, labels: Record<string, string> = {}) {
    const metrics = await registry.getMetricsAsJSON();
    for (const metric of metrics) {
        for (const v of metric.values as { value: number; labels: Record<string, string | number>; metricName?: string }[]) {
            if ((v.metricName ?? metric.name) !== name) continue;
            if (Object.entries(labels).every(([k, want]) => String(v.labels[k]) === want)) return v.value;
        }
    }
    return undefined;
}

test('counts the events saved and the ones sent to the dead-letter topic', async () => {
    const traces = (await value('tracelens_worker_events_saved_total', { table: 'traces' })) ?? 0;
    const observations = (await value('tracelens_worker_events_saved_total', { table: 'observations' })) ?? 0;
    const dead = (await value('tracelens_worker_events_dead_lettered_total')) ?? 0;

    countBatch({ traces: 3, observations: 5, dead: 2 });

    assert.equal(await value('tracelens_worker_events_saved_total', { table: 'traces' }), traces + 3);
    assert.equal(await value('tracelens_worker_events_saved_total', { table: 'observations' }), observations + 5);
    assert.equal(await value('tracelens_worker_events_dead_lettered_total'), dead + 2);
});

test('times every insert and counts the ones that fail', async () => {
    const timed = (await value('tracelens_worker_insert_duration_seconds_count', { table: 'traces' })) ?? 0;
    const failed = (await value('tracelens_worker_insert_failures_total', { table: 'observations' })) ?? 0;

    await timedInsert('traces', async () => {})([]);
    await assert.rejects(
        timedInsert('observations', async () => {
            throw new Error('ClickHouse is down');
        })([]),
        /ClickHouse is down/
    );

    assert.equal(await value('tracelens_worker_insert_duration_seconds_count', { table: 'traces' }), timed + 1);
    assert.equal(await value('tracelens_worker_insert_failures_total', { table: 'observations' }), failed + 1);
});

test('lag is how many events each partition still has to read', () => {
    const ends = [
        { partition: 0, high: '10', low: '0' },
        { partition: 1, high: '5', low: '2' },
        { partition: 2, high: '8', low: '8' },
    ];
    const committed = [
        { partition: 0, offset: '7' },
        { partition: 1, offset: '-1' }, // Never read: everything still in Kafka waits
    ];
    assert.deepEqual(lagFrom(ends, committed), [
        { partition: 0, lag: 3 },
        { partition: 1, lag: 3 },
        { partition: 2, lag: 0 },
    ]);
});

test('reports the lag when Prometheus asks, and no figure when Kafka cannot be reached', async () => {
    setLagReader(async () => [
        { partition: 0, lag: 4 },
        { partition: 1, lag: 0 },
    ]);
    const text = await registry.metrics();
    assert.match(text, /tracelens_worker_consumer_lag\{partition="0"\} 4/);
    assert.match(text, /tracelens_worker_consumer_lag\{partition="1"\} 0/);

    // An old figure would look current, so none is better
    setLagReader(async () => {
        throw new Error('Kafka is down');
    });
    assert.doesNotMatch(await registry.metrics(), /tracelens_worker_consumer_lag\{/);
});

test('says whether the worker is reading from Kafka', async () => {
    assert.match(await registry.metrics(), /tracelens_worker_consumer_reading \d/);
});
