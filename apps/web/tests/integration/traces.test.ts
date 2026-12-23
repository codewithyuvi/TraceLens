import assert from 'node:assert/strict';
import { before, describe, test } from 'node:test';
import { newAccount, newProject, sendTraces, traceEvents, useTestAccounts, waitFor, type Account } from './helpers';

useTestAccounts();

const near = (actual: number, expected: number) => assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} is not ${expected}`);

describe('traces, costs and the overview', () => {
    let account: Account;
    let other: Account;
    let main: { id: string; key: string };
    let side: { id: string; key: string };
    const ids: Record<string, string> = {};

    before(async () => {
        account = await newAccount();
        other = await newAccount();
        main = await newProject(account, 'Main');
        side = await newProject(account, 'Side');

        const add = (name: string, opts: Omit<Parameters<typeof traceEvents>[0], 'name'>) => {
            const t = traceEvents({ ...opts, name });
            ids[name] = t.traceId;
            return t.events;
        };
        await sendTraces(main.key, [
            ...add('priced', { model: 'gpt-4o-mini-2024-07-18', promptTokens: 1000, completionTokens: 500, userId: 'alice', sessionId: 's1', tags: ['prod'], input: 'Where is order 1234?' }),
            ...add('unknown-model', { model: 'my-own-model', promptTokens: 10, completionTokens: 10, userId: 'bob' }),
            ...add('only-total', { model: 'gpt-4o-mini', totalTokens: 50 }),
            ...add('no-tokens', {}),
            ...add('failed', { model: 'gpt-4o-mini', status: 'error', output: 'Timed out', tags: ['prod', 'beta'] }),
            ...add('old', { ageHours: 48, model: 'gpt-4o-mini', promptTokens: 1000, completionTokens: 0 }),
            ...add('100% sure', { input: 'file_name.txt' }),
        ]);
        await sendTraces(side.key, add('side-trace', { model: 'gpt-4o', promptTokens: 100, completionTokens: 100 }));
        await waitFor(async () => (await account.call('GET', '/api/traces')).body.traces?.length === 8, 'the test traces');
    });

    const list = async (query = '', who = account) => {
        const res = await who.call('GET', `/api/traces${query}`);
        assert.equal(res.status, 200);
        return res.body.traces as any[];
    };
    const names = async (query: string) => (await list(query)).map((t) => t.name).sort();

    test('lists traces with their cost', async () => {
        const traces = await list();
        const byName = Object.fromEntries(traces.map((t) => [t.name, t]));
        near(byName.priced.spend.cost, 0.00045); // gpt-4o-mini: $0.15 and $0.60 per million
        assert.equal(byName.priced.spend.unpriced, false);
        assert.equal(byName['unknown-model'].spend.unpriced, true);
        assert.deepEqual(byName['only-total'].spend, { cost: 0, unpriced: true });
        assert.equal(byName['no-tokens'].spend, null);
        near(byName['side-trace'].spend.cost, 0.00125); // gpt-4o: $2.50 and $10 per million
        // Newest first
        const times = traces.map((t) => t.timestamp);
        assert.deepEqual(times, [...times].sort().reverse());
    });

    test('filters traces', async () => {
        assert.deepEqual(await names(`?project=${side.id}`), ['side-trace']);
        assert.deepEqual(await names('?status=error'), ['failed']);
        assert.deepEqual(await names('?user=alice'), ['priced']);
        assert.deepEqual(await names('?session=s1'), ['priced']);
        assert.deepEqual(await names('?tag=beta'), ['failed']);
        assert.deepEqual(await names('?tag=prod'), ['failed', 'priced']);
        assert.deepEqual(await names('?q=ORDER%201234'), ['priced']); // Search ignores case
        assert.deepEqual(await names('?q=timed%20out'), ['failed']);
        assert.ok(!(await names('?hours=24')).includes('old'));
        assert.ok((await names('?hours=72')).includes('old'));
        assert.equal((await list('?status=nonsense&hours=-1')).length, 8); // Bad filters are ignored
        // % and _ are searched as themselves
        assert.deepEqual(await names('?q=100%25'), ['100% sure']);
        assert.deepEqual(await names('?q=file_name'), ['100% sure']);
        assert.deepEqual(await names('?q=file%25name'), []);
        assert.deepEqual(await names('?q=or_er'), []);
    });

    test('shows a trace with its steps and their cost', async () => {
        const res = await account.call('GET', `/api/traces/${ids.priced}`);
        assert.equal(res.status, 200);
        assert.equal(res.body.trace.name, 'priced');
        near(res.body.trace.spend.cost, 0.00045);
        const [step] = res.body.observations;
        assert.deepEqual([step.type, step.model, step.prompt_tokens, step.completion_tokens], ['generation', 'gpt-4o-mini-2024-07-18', 1000, 500]);
        near(step.spend.cost, 0.00045);
        assert.equal((await account.call('GET', '/api/traces/no-such-trace')).status, 404);
    });

    test("another account cannot see a user's traces", async () => {
        assert.deepEqual(await list('', other), []);
        assert.deepEqual(await list(`?project=${main.id}`, other), []);
        assert.equal((await other.call('GET', `/api/traces/${ids.priced}`)).status, 404);
        const overview = await other.call('GET', '/api/overview?days=7');
        assert.equal(overview.body.requests, 0);
    });

    test('adds up the overview', async () => {
        const res = await account.call('GET', '/api/overview?days=7&tz=Asia/Kolkata');
        assert.equal(res.status, 200);
        const o = res.body;
        assert.equal(o.requests, 8);
        assert.equal(o.errors, 1);
        near(o.averageMs, 120);
        near(o.spend.cost, 0.00045 + 0.00015 + 0.00125);
        assert.equal(o.spend.unpriced, true);
        // The most expensive model first
        assert.deepEqual(o.models.map((m: any) => m.model).slice(0, 2), ['gpt-4o', 'gpt-4o-mini-2024-07-18']);
        assert.equal(o.buckets.reduce((sum: number, b: any) => sum + b.requests, 0), 8);

        const oneProject = await account.call('GET', `/api/overview?days=1&project=${side.id}`);
        assert.equal(oneProject.body.requests, 1);
        // Unknown time zones and ranges fall back to safe values
        assert.equal((await account.call('GET', '/api/overview?days=999&tz=Not/AZone')).status, 200);
    });

    test('your own prices change the cost', async () => {
        const price = (body: unknown) => account.call('PUT', '/api/prices', body);
        for (const bad of [{}, { model: 'x' }, { model: '', input: 1, output: 1 }, { model: 'x', input: -1, output: 1 }, { model: 'x', input: '1', output: 1 }]) {
            assert.equal((await price(bad)).status, 400, JSON.stringify(bad));
        }
        // Saved under the plain model name
        assert.equal((await price({ model: 'OpenAI/GPT-4o-mini-2024-07-18', input: 1, output: 2 })).status, 200);
        assert.equal((await price({ model: 'my-own-model', input: 1000, output: 1000 })).status, 200);

        const prices = (await account.call('GET', '/api/prices')).body.prices;
        assert.deepEqual(prices.find((p: any) => p.model === 'gpt-4o-mini'), { model: 'gpt-4o-mini', input: 1, output: 2, custom: true });

        const byName = Object.fromEntries((await list()).map((t) => [t.name, t]));
        near(byName.priced.spend.cost, 0.002); // 1000 × $1 + 500 × $2, per million
        assert.deepEqual(byName['unknown-model'].spend, { cost: 0.02, unpriced: false });

        // Other accounts keep the built-in price
        const theirs = (await other.call('GET', '/api/prices')).body.prices.find((p: any) => p.model === 'gpt-4o-mini');
        assert.deepEqual(theirs, { model: 'gpt-4o-mini', input: 0.15, output: 0.6, custom: false });

        assert.equal((await account.call('DELETE', '/api/prices?model=gpt-4o-mini')).status, 200);
        near((await list()).find((t) => t.name === 'priced').spend.cost, 0.00045);
    });
});

describe('pages of traces', () => {
    test('shows 50 traces a page', async () => {
        const account = await newAccount();
        const { key } = await newProject(account);
        const events = Array.from({ length: 55 }, (_, i) => traceEvents({ name: `t${i}`, ageHours: i / 100 }).events).flat();
        await sendTraces(key, events);
        const first = await waitFor(async () => {
            const res = await account.call('GET', '/api/traces');
            return res.body.next ? res.body : null;
        }, '55 traces');
        assert.equal(first.traces.length, 50);
        const second = (await account.call('GET', `/api/traces?before=${encodeURIComponent(first.next)}`)).body;
        assert.equal(second.traces.length, 5);
        assert.equal(second.next, null);
        const all = [...first.traces, ...second.traces].map((t: any) => t.name);
        assert.equal(new Set(all).size, 55);
    });
});
