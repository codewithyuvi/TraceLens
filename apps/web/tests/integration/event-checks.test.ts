import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { countRows, ingest, newAccount, newProject, sendTraces, traceEvents, useTestAccounts, waitFor } from './helpers';

useTestAccounts();

const post = (key: string, body: unknown) => ingest(key, '/v1/traces', { method: 'POST', body: JSON.stringify(body) });

describe('the ingest API checks each event', () => {
    test('a request with a bad event gets a 400 naming it, and none of its events are stored', async () => {
        const account = await newAccount();
        const { id, key } = await newProject(account);

        const good = traceEvents({ name: 'good', model: 'gpt-4o-mini', promptTokens: 10, completionTokens: 5 });
        const noTimestamp = { kind: 'trace', data: { traceId: crypto.randomUUID(), name: 'no time' } };
        const res = await post(key, { events: [...good.events, noTimestamp, { kind: 'span', data: {} }] });
        assert.equal(res.status, 400);
        const body = await res.json();
        assert.equal(body.error, '2 events are not valid, so none were accepted. First: events[2].data.timestamp is required');
        assert.deepEqual(
            body.problems.map((p: any) => p.problem),
            ['events[2].data.timestamp is required', 'events[3].kind must be "trace" or "observation"']
        );

        // Events queue in order, so once a later trace is stored the rejected ones would have been too
        const later = traceEvents({ name: 'later' });
        await sendTraces(key, later.events);
        await waitFor(async () => (await countRows('traces', id)) === 1, 'the later trace');
        assert.equal(await countRows('observations', id), 0);
        const { traces } = (await account.call('GET', '/api/traces')).body;
        assert.deepEqual(traces.map((t: any) => t.trace_id), [later.traceId]);
    });

    test('wrong types are named', async () => {
        const { key } = await newProject(await newAccount());
        const [trace, step] = traceEvents({ name: 'x', model: 'gpt-4o', promptTokens: 1 }).events as any[];
        const res = await post(key, {
            events: [
                { ...trace, data: { ...trace.data, timestamp: '2026-01-31 12:00:00', tags: 'a' } },
                { ...step, data: { ...step.data, promptTokens: -1, type: 'llm' } },
            ],
        });
        assert.equal(res.status, 400);
        assert.deepEqual(
            (await res.json()).problems.map((p: any) => p.problem),
            [
                'events[0].data.timestamp must be an ISO 8601 date and time with a time zone, such as 2026-01-31T12:00:00.000Z',
                'events[0].data.tags must be a list of strings',
                'events[1].data.type must be one of: span, generation, tool, retrieval',
                'events[1].data.promptTokens must be a whole number, 0 or more',
            ]
        );
    });

    test('a body without events is still refused as before', async () => {
        const { key } = await newProject(await newAccount());
        for (const body of [{}, { events: [] }, { events: 'x' }]) {
            const res = await post(key, body);
            assert.equal(res.status, 400);
            assert.equal((await res.json()).error, 'events must be a non-empty array');
        }
    });
});
