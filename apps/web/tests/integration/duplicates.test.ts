import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { countRows, newAccount, newProject, sendTraces, traceEvents, useTestAccounts, waitFor } from './helpers';

useTestAccounts();

const near = (actual: number, expected: number) => assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} is not ${expected}`);

// An SDK sends a batch again when it did not get the answer to the first try, and the
// worker saves a batch again when it restarts before Kafka records it as done.
describe('the same trace arriving twice', () => {
    test('is shown and counted once', async () => {
        const account = await newAccount();
        const { id, key } = await newProject(account);
        const { traceId, events } = traceEvents({ name: 'sent-twice', model: 'gpt-4o-mini', promptTokens: 1000, completionTokens: 500 });

        await sendTraces(key, events);
        await sendTraces(key, events);
        // Both copies have reached ClickHouse
        await waitFor(async () => (await countRows('traces', id)) === 2 && (await countRows('observations', id)) === 2, 'both copies');

        const { traces } = (await account.call('GET', '/api/traces')).body;
        assert.deepEqual(traces.map((t: any) => t.trace_id), [traceId]);
        near(traces[0].spend.cost, 0.00045); // Not doubled

        const detail = (await account.call('GET', `/api/traces/${traceId}`)).body;
        assert.equal(detail.observations.length, 1);
        near(detail.trace.spend.cost, 0.00045);

        const overview = (await account.call('GET', '/api/overview?days=1')).body;
        assert.equal(overview.requests, 1);
        near(overview.spend.cost, 0.00045);
        assert.deepEqual(overview.models.map((m: any) => m.calls), [1]);
    });
});
