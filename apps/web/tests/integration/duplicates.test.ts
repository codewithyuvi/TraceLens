import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { clickhouse, newAccount, newProject, sendTraces, traceEvents, useTestAccounts, waitFor } from './helpers';

useTestAccounts();

const near = (actual: number, expected: number) => assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} is not ${expected}`);

// When each table last saved a row of the project, or null until both have one
async function lastSaved(projectId: string) {
    const times = { traces: 0, observations: 0 };
    for (const table of ['traces', 'observations'] as const) {
        const result = await clickhouse.query({
            query: `SELECT toUnixTimestamp64Milli(max(inserted_at)) AS t, count() AS n FROM ${table} WHERE project_id = {p:String}`,
            query_params: { p: projectId },
            format: 'JSONEachRow',
        });
        const [row] = await result.json<{ t: string; n: string }>();
        if (Number(row.n) === 0) return null;
        times[table] = Number(row.t);
    }
    return times;
}

// An SDK sends a batch again when it did not get the answer to the first try, and the
// worker saves a batch again when it restarts before Kafka records it as done.
describe('the same trace arriving twice', () => {
    test('is shown and counted once', async () => {
        const account = await newAccount();
        const { id, key } = await newProject(account);
        const { traceId, events } = traceEvents({ name: 'sent-twice', model: 'gpt-4o-mini', promptTokens: 1000, completionTokens: 500 });

        await sendTraces(key, events);
        const first = await waitFor(() => lastSaved(id), 'the first copy');
        await sendTraces(key, events);
        // ClickHouse may merge the copies at any time, so the second one is known by its later save time
        await waitFor(async () => {
            const last = await lastSaved(id);
            return last && last.traces > first.traces && last.observations > first.observations;
        }, 'the second copy');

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
