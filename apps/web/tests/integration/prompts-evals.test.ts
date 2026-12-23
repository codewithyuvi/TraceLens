import assert from 'node:assert/strict';
import { afterEach, describe, test } from 'node:test';
import { getProviderKey, saveProviderKey } from '../../src/lib/provider-keys';
import { EvalError, runEvaluation } from '../../src/lib/evaluator';
import { ingest, newAccount, newProject, prisma, useTestAccounts, type Account } from './helpers';

useTestAccounts();

describe('prompts', () => {
    test('saves versions and makes the first one live', async () => {
        const account = await newAccount();
        const { id, key } = await newProject(account);
        const create = (body: object) => account.call('POST', '/api/prompts', { projectId: id, ...body });

        for (const bad of [{ name: 'p' }, { template: 't' }, { name: ' ', template: 't' }, { name: 'p', template: ' ' }]) {
            assert.equal((await create(bad)).status, 400, JSON.stringify(bad));
        }
        const v1 = (await create({ name: ' support ', template: ' You help. ' })).body.prompt;
        const v2 = (await create({ name: 'support', template: 'You help kindly.', model: 'gemini-3.5-flash-lite' })).body.prompt;
        const other = (await create({ name: 'other', template: 'x' })).body.prompt;
        assert.deepEqual(
            [v1.name, v1.version, v1.template, v1.model, v1.isActive],
            ['support', 1, 'You help.', 'gpt-4o-mini', true]
        );
        assert.deepEqual([v2.version, v2.model, v2.isActive], [2, 'gemini-3.5-flash-lite', false]);
        assert.deepEqual([other.version, other.isActive], [1, true]);

        // Apps get the live version with their API key
        const live = async () => (await (await ingest(key, '/v1/prompts/support')).json()).prompt;
        assert.equal((await live()).version, 1);
        assert.equal((await account.call('POST', `/api/prompts/${v2.id}/activate`)).status, 200);
        assert.equal((await live()).version, 2);
        assert.equal((await ingest(key, '/v1/prompts/missing')).status, 404);

        const versions = (await account.call('GET', `/api/prompts?projectId=${id}`)).body.prompts;
        assert.deepEqual(versions.map((p: any) => [p.name, p.version, p.isActive]), [
            ['other', 1, true],
            ['support', 2, true],
            ['support', 1, false],
        ]);
    });

    test('keeps the live version while others exist', async () => {
        const account = await newAccount();
        const { id } = await newProject(account);
        const create = async () => (await account.call('POST', '/api/prompts', { projectId: id, name: 'p', template: 't' })).body.prompt;
        const v1 = await create();
        const v2 = await create();

        assert.equal((await account.call('DELETE', `/api/prompts/${v1.id}`)).status, 409); // Live, and v2 exists
        assert.equal((await account.call('DELETE', `/api/prompts/${v2.id}`)).status, 200);
        assert.equal((await account.call('DELETE', `/api/prompts/${v1.id}`)).status, 200); // The only one left
        assert.equal((await account.call('DELETE', `/api/prompts/${v1.id}`)).status, 404);
    });

    test("another account cannot use a user's prompts", async () => {
        const owner = await newAccount();
        const other = await newAccount();
        const { id } = await newProject(owner);
        const prompt = (await owner.call('POST', '/api/prompts', { projectId: id, name: 'p', template: 't' })).body.prompt;

        assert.equal((await other.call('POST', '/api/prompts', { projectId: id, name: 'p', template: 'x' })).status, 404);
        assert.deepEqual((await other.call('GET', `/api/prompts?projectId=${id}`)).body.prompts, []);
        assert.equal((await other.call('POST', `/api/prompts/${prompt.id}/activate`)).status, 404);
        assert.equal((await other.call('DELETE', `/api/prompts/${prompt.id}`)).status, 404);
        assert.equal(await prisma.promptVersion.count({ where: { projectId: id } }), 1);
    });
});

describe('datasets', () => {
    test('adds, changes and deletes questions', async () => {
        const account = await newAccount();
        const { id } = await newProject(account);
        assert.equal((await account.call('POST', '/api/datasets', { projectId: id, name: ' ' })).status, 400);
        const dataset = (await account.call('POST', '/api/datasets', { projectId: id, name: ' FAQ ', description: '  ' })).body.dataset;
        assert.deepEqual([dataset.name, dataset.description], ['FAQ', null]);

        const add = (body: object) => account.call('POST', '/api/datasets', { action: 'add-item', datasetId: dataset.id, ...body });
        assert.equal((await add({ input: 'q' })).status, 400);
        assert.equal((await add({ input: ' ', expectedOutput: 'a' })).status, 400);
        const item = (await add({ input: ' What is Kafka? ', expectedOutput: ' A log. ', criteria: ' One sentence. ' })).body.item;
        assert.deepEqual([item.input, item.expectedOutput, item.criteria], ['What is Kafka?', 'A log.', 'One sentence.']);
        const plain = (await add({ input: 'q2', expectedOutput: 'a2', criteria: '  ' })).body.item;
        assert.equal(plain.criteria, null);

        const edit = (body: object) => account.call('PATCH', `/api/datasets/items/${item.id}`, body);
        assert.equal((await edit({ input: 'q', expectedOutput: '' })).status, 400);
        await edit({ input: 'Q', expectedOutput: 'A' }); // No criteria: the rule is kept
        assert.equal((await prisma.goldenDatasetItem.findUnique({ where: { id: item.id } }))!.criteria, 'One sentence.');
        await edit({ input: 'Q', expectedOutput: 'A', criteria: '' }); // Empty: the rule is removed
        assert.equal((await prisma.goldenDatasetItem.findUnique({ where: { id: item.id } }))!.criteria, null);

        assert.equal((await account.call('PATCH', `/api/datasets/${dataset.id}`, { name: 'Renamed' })).status, 200);
        assert.equal((await account.call('PATCH', `/api/datasets/${dataset.id}`, { name: '' })).status, 400);
        assert.equal((await account.call('DELETE', `/api/datasets/items/${plain.id}`)).status, 200);

        const [listed] = (await account.call('GET', '/api/datasets')).body.datasets;
        assert.deepEqual([listed.name, listed.items.map((i: any) => i.input)], ['Renamed', ['Q']]);

        assert.equal((await account.call('DELETE', `/api/datasets/${dataset.id}`)).status, 200);
        assert.equal(await prisma.goldenDatasetItem.count({ where: { datasetId: dataset.id } }), 0);
    });

    test("another account cannot use a user's datasets", async () => {
        const owner = await newAccount();
        const other = await newAccount();
        const { id } = await newProject(owner);
        const dataset = (await owner.call('POST', '/api/datasets', { projectId: id, name: 'd' })).body.dataset;
        const item = (await owner.call('POST', '/api/datasets', { action: 'add-item', datasetId: dataset.id, input: 'q', expectedOutput: 'a' })).body.item;

        assert.equal((await other.call('POST', '/api/datasets', { projectId: id, name: 'x' })).status, 404);
        assert.equal((await other.call('POST', '/api/datasets', { action: 'add-item', datasetId: dataset.id, input: 'q', expectedOutput: 'a' })).status, 404);
        assert.equal((await other.call('PATCH', `/api/datasets/${dataset.id}`, { name: 'x' })).status, 404);
        assert.equal((await other.call('PATCH', `/api/datasets/items/${item.id}`, { input: 'x', expectedOutput: 'x' })).status, 404);
        assert.equal((await other.call('DELETE', `/api/datasets/items/${item.id}`)).status, 404);
        assert.equal((await other.call('DELETE', `/api/datasets/${dataset.id}`)).status, 404);
        assert.deepEqual((await other.call('GET', '/api/datasets')).body.datasets, []);
        assert.equal((await prisma.goldenDatasetItem.findUnique({ where: { id: item.id } }))!.input, 'q');
    });
});

// ---------- Evals ----------

async function evalSetup(account: Account, model = 'gpt-4o-mini', items: Array<{ input: string; expectedOutput: string; criteria?: string }> = []) {
    const project = await newProject(account);
    const prompt = (await account.call('POST', '/api/prompts', { projectId: project.id, name: 'bot', template: 'You are a bot.', model })).body.prompt;
    const dataset = (await account.call('POST', '/api/datasets', { projectId: project.id, name: 'd' })).body.dataset;
    for (const item of items) {
        await account.call('POST', '/api/datasets', { action: 'add-item', datasetId: dataset.id, ...item });
    }
    return { project, prompt, dataset };
}

const QUESTIONS = [
    { input: 'What is Kafka?', expectedOutput: 'An event log.', criteria: 'Answer in one sentence.' },
    { input: 'What is Redis?', expectedOutput: 'A key-value store.' },
];

describe('starting evals', () => {
    test('refuses evals that cannot run, and makes no run', async () => {
        const account = await newAccount();
        const other = await newAccount();
        const a = await evalSetup(account, 'gpt-4o-mini', QUESTIONS);
        const empty = await evalSetup(account);
        const claude = await evalSetup(account, 'claude-sonnet-4-5', QUESTIONS);
        const start = (body: object, who = account) => who.call('POST', '/api/evals', body);
        const ids = { projectId: a.project.id, datasetId: a.dataset.id, promptVersionId: a.prompt.id };

        assert.equal((await start({ projectId: a.project.id })).status, 400);
        assert.equal((await start(ids, other)).status, 404);
        assert.equal((await start({ ...ids, datasetId: empty.dataset.id })).status, 404); // Another project's dataset
        assert.equal((await start({ ...ids, promptVersionId: empty.prompt.id })).status, 404);

        const noQuestions = await start({ projectId: empty.project.id, datasetId: empty.dataset.id, promptVersionId: empty.prompt.id });
        assert.deepEqual([noQuestions.status, noQuestions.body.error], [400, 'Add a question to this dataset first.']);
        const unsupported = await start({ projectId: claude.project.id, datasetId: claude.dataset.id, promptVersionId: claude.prompt.id });
        assert.equal(unsupported.status, 400);
        assert.match(unsupported.body.error, /OpenAI and Gemini/);
        const noKey = await start(ids);
        assert.deepEqual([noKey.status, noKey.body.error], [400, 'Add your OpenAI key in Settings to run evals with gpt-4o-mini.']);

        // CI starts evals with the project's API key instead of a login
        const withKey = (key: string, body: object) =>
            fetch(`${process.env.TEST_WEB_URL || 'http://localhost:3002'}/api/evals`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'x-api-key': key },
                body: JSON.stringify(body),
            });
        assert.equal((await withKey(a.project.key, ids)).status, 400); // Allowed, but no OpenAI key
        assert.equal((await withKey(empty.project.key, ids)).status, 404); // Another project
        assert.equal((await withKey('tl_00000000000000000000000000000000', ids)).status, 401);

        assert.equal(await prisma.evalRun.count({ where: { projectId: { in: [a.project.id, empty.project.id, claude.project.id] } } }), 0);
    });
});

describe('provider keys', () => {
    test('are stored encrypted and only work for their owner', async () => {
        const owner = await newAccount();
        const other = await newAccount();
        const key = 'sk-test-' + 'k'.repeat(40) + 'WXYZ';
        await saveProviderKey(owner.id, 'openai', key);

        const row = await prisma.providerKey.findUniqueOrThrow({ where: { userId_provider: { userId: owner.id, provider: 'openai' } } });
        assert.ok(!row.encrypted.includes(key) && !Buffer.from(row.encrypted, 'base64').toString('latin1').includes('kkkk'));
        assert.equal(row.lastFour, 'WXYZ');
        assert.equal(await getProviderKey(owner.id, 'openai'), key);
        assert.equal(await getProviderKey(owner.id, 'gemini'), null);

        // A copy of the encrypted key in another user's row cannot be read
        await prisma.providerKey.create({ data: { userId: other.id, provider: 'openai', encrypted: row.encrypted, lastFour: 'WXYZ' } });
        await assert.rejects(getProviderKey(other.id, 'openai'));

        const listed = await owner.call('GET', '/api/provider-keys');
        assert.deepEqual(listed.body.keys, [{ provider: 'openai', lastFour: 'WXYZ' }]);
        assert.ok(!JSON.stringify(listed.body).includes(row.encrypted));

        // Checked before any call to the provider
        assert.equal((await owner.call('PUT', '/api/provider-keys', { provider: 'anthropic', key })).status, 400);
        assert.equal((await owner.call('PUT', '/api/provider-keys', { provider: 'openai', key: 'short' })).status, 400);
        assert.equal((await owner.call('PUT', '/api/provider-keys', { provider: 'openai', key: 'has spaces in it '.repeat(3) })).status, 400);

        await other.call('DELETE', '/api/provider-keys?provider=openai');
        assert.equal(await getProviderKey(owner.id, 'openai'), key); // Only their own was removed
        await owner.call('DELETE', '/api/provider-keys?provider=openai');
        assert.deepEqual((await owner.call('GET', '/api/provider-keys')).body.keys, []);
    });
});

// A stand-in for OpenAI, used in place of fetch while evals run in this process
type Reply = { status?: number; body: unknown } | ((request: any) => { status?: number; body: unknown });
const realFetch = globalThis.fetch;
const sent: Array<{ url: string; headers: Record<string, string>; body: any }> = [];

function fakeProvider(answer: Reply, judge: Reply) {
    sent.length = 0;
    globalThis.fetch = (async (url: string, init: RequestInit) => {
        // The test's own calls to the web app go through
        if (!String(url).startsWith('https://api.openai.com/')) return realFetch(url, init);
        const body = JSON.parse(String(init.body));
        sent.push({ url, headers: init.headers as Record<string, string>, body });
        const isJudge = String(body.messages[0].content).startsWith('You are an impartial LLM-as-a-judge');
        let reply = isJudge ? judge : answer;
        if (typeof reply === 'function') reply = reply(body);
        return new Response(JSON.stringify(reply.body), { status: reply.status ?? 200, headers: { 'Content-Type': 'application/json' } });
    }) as typeof fetch;
}
const chat = (content: string) => ({ body: { choices: [{ message: { content } }] } });

describe('running evals', () => {
    afterEach(() => {
        globalThis.fetch = realFetch;
    });

    async function ready(model = 'openai/gpt-4o-mini') {
        const account = await newAccount();
        const setup = await evalSetup(account, model, QUESTIONS);
        await saveProviderKey(account.id, 'openai', 'sk-test-' + 'x'.repeat(40));
        const run = () =>
            runEvaluation({ projectId: setup.project.id, datasetId: setup.dataset.id, promptVersionId: setup.prompt.id });
        return { account, ...setup, run };
    }

    test('scores each answer with the judge', async () => {
        const { run, account, dataset } = await ready();
        let n = 0;
        fakeProvider(
            (req) => chat(`Answer to: ${req.messages[1].content}`),
            () => chat(`Sure! {"score": ${[0.8, 1.7][n++]}, "reasoning": "Close enough."}`)
        );
        const result = await run();

        assert.equal(result.status, 'completed');
        assert.equal(result.avgScore, 0.9); // 0.8 and 1.7, which is capped at 1
        assert.deepEqual(result.results.map((r) => [r.output, r.score, r.reasoning]), [
            ['Answer to: What is Kafka?', 0.8, 'Close enough.'],
            ['Answer to: What is Redis?', 1, 'Close enough.'],
        ]);

        const [answer, judge, , judge2] = sent;
        assert.equal(answer.url, 'https://api.openai.com/v1/chat/completions');
        assert.equal(answer.headers.Authorization, 'Bearer sk-test-' + 'x'.repeat(40));
        assert.equal(answer.body.model, 'gpt-4o-mini'); // Without the "openai/" prefix
        assert.deepEqual(answer.body.messages, [
            { role: 'system', content: 'You are a bot.' },
            { role: 'user', content: 'What is Kafka?' },
        ]);
        assert.equal(judge.body.model, 'gpt-4o-mini');
        assert.match(judge.body.messages[0].content, /Rule for the actual answer: Answer in one sentence\./);
        assert.doesNotMatch(judge2.body.messages[0].content, /Rule for the actual answer/);

        const runs = (await account.call('GET', '/api/evals')).body.evalRuns;
        assert.deepEqual(runs.map((r: any) => [r.status, r.avgScore, r.results.length]), [['completed', 0.9, 2]]);

        // Version comparison shows the latest finished run of each version
        const compared = (await account.call('GET', `/api/evals/compare?datasetId=${dataset.id}`)).body.runs;
        assert.deepEqual(compared.map((r: any) => [r.promptVersion.version, r.results.map((x: any) => x.score)]), [[1, [0.8, 1]]]);
    });

    test('compares the latest finished run of each prompt version', async () => {
        const { account, project, dataset, run } = await ready();
        const v2 = (await account.call('POST', '/api/prompts', { projectId: project.id, name: 'bot', template: 'Be brief.', model: 'gpt-4o-mini' })).body.prompt;
        const runVersion = (promptVersionId: string) => runEvaluation({ projectId: project.id, datasetId: dataset.id, promptVersionId });

        fakeProvider(chat('old'), chat('{"score": 0.2, "reasoning": "r"}'));
        await run();
        fakeProvider(chat('new'), chat('{"score": 0.6, "reasoning": "r"}'));
        await run();
        fakeProvider(chat('v2'), chat('{"score": 1, "reasoning": "r"}'));
        await runVersion(v2.id);
        fakeProvider(chat('v2'), chat('no score here'));
        await assert.rejects(runVersion(v2.id), EvalError); // Failed runs are left out

        const compared = (await account.call('GET', `/api/evals/compare?datasetId=${dataset.id}`)).body.runs;
        assert.deepEqual(
            compared.map((r: any) => [r.promptVersion.version, r.results[0].output, r.results[0].score]).sort(),
            [[1, 'new', 0.6], [2, 'v2', 1]]
        );
        const other = await newAccount();
        assert.deepEqual((await other.call('GET', `/api/evals/compare?datasetId=${dataset.id}`)).body.runs, []);
        assert.deepEqual((await other.call('GET', '/api/evals')).body.evalRuns, []);
    });

    test('says why a run failed', async () => {
        const { run, project } = await ready();
        const failedRun = async (answer: Reply, judge: Reply = chat('{"score":1,"reasoning":"r"}')) => {
            fakeProvider(answer, judge);
            await assert.rejects(run(), EvalError);
            const latest = await prisma.evalRun.findFirstOrThrow({ where: { projectId: project.id }, orderBy: { createdAt: 'desc' } });
            assert.equal(latest.status, 'failed');
            return { error: latest.error, calls: sent.length };
        };

        assert.deepEqual(await failedRun({ status: 401, body: { error: { message: 'Incorrect API key provided' } } }), {
            error: 'OpenAI did not accept your API key. Check it in Settings.',
            calls: 1,
        });
        const quota = await failedRun({ status: 429, body: { error: { code: 'insufficient_quota', message: 'You exceeded your quota' } } });
        assert.equal(quota.calls, 1); // Not tried again: more tries cannot help
        assert.match(quota.error!, /You exceeded your quota/);
        const badModel = await failedRun({ status: 404, body: { error: { message: 'The model does not exist' } } });
        assert.match(badModel.error!, /OpenAI returned an error for gpt-4o-mini: The model does not exist/);
        const noScore = await failedRun(chat('fine'), chat('I think it is good'));
        assert.equal(noScore.error, 'The judge did not return a score. Run the eval again.');
    });

    test('tries again when the provider has a passing problem', async () => {
        const { run } = await ready();
        let failures = 1;
        fakeProvider(
            () => (failures-- > 0 ? { status: 503, body: { error: { message: 'Overloaded' } } } : chat('ok')),
            chat('{"score":1,"reasoning":"r"}')
        );
        const started = Date.now();
        const result = await run();
        assert.equal(result.status, 'completed');
        assert.equal(result.error, null); // The waiting note is cleared
        assert.ok(Date.now() - started >= 2000, 'waits 2 seconds before trying again');
        assert.equal(sent.length, 5); // One failed try, then 2 answers and 2 judgments
    });
});
