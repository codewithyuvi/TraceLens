import assert from 'node:assert/strict';
import { test } from 'node:test';
import { healthReport, probe } from './health';

test('a check that answers is ok; one that throws, says no or hangs is unreachable', async () => {
    assert.equal(await probe(async () => 1), 'ok');
    assert.equal(await probe(async () => undefined), 'ok');
    assert.equal(await probe(async () => false), 'unreachable');
    assert.equal(await probe(async () => { throw new Error('connection refused'); }), 'unreachable');

    const started = Date.now();
    assert.equal(await probe(() => new Promise(() => {}), 50), 'unreachable');
    assert.ok(Date.now() - started < 1000);
});

test('the report is 200 only when every dependency is ok', () => {
    assert.deepEqual(healthReport('web', { postgres: 'ok', clickhouse: 'ok' }), {
        code: 200,
        body: { status: 'ok', service: 'web', postgres: 'ok', clickhouse: 'ok' },
    });
    assert.deepEqual(healthReport('worker', { kafka: 'starting', clickhouse: 'ok' }), {
        code: 503,
        body: { status: 'down', service: 'worker', kafka: 'starting', clickhouse: 'ok' },
    });
});
