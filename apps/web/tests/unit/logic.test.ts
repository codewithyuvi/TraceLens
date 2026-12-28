// Fast tests of the web app's own logic. They need no database or running app.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { costOf, modelKey, type Price, type TokenUsage } from '../../src/lib/pricing';
import { findProvider, isProviderId } from '../../src/lib/providers';
import { formatCost, parseUtc, prettyText, tracesUrl } from '../../src/lib/format';
import {
    clearFailures,
    hashPassword,
    isLockedOut,
    readCredentials,
    recordFailure,
    verifyPassword,
} from '../../src/lib/auth';

// ---------- Costs ----------

test('model names from providers and gateways map to one price', () => {
    for (const name of [
        'gpt-4o-mini',
        'GPT-4o-mini',
        ' gpt-4o-mini ',
        'gpt-4o-mini-2024-07-18',
        'openai/gpt-4o-mini',
        'openrouter/openai/gpt-4o-mini-2024-07-18',
    ]) {
        assert.equal(modelKey(name), 'gpt-4o-mini', name);
    }
    assert.equal(modelKey('claude-sonnet-4-5@20250929'), 'claude-sonnet-4-5');
    assert.equal(modelKey('gemini-3.5-flash-lite'), 'gemini-3.5-flash-lite');
});

const prices = new Map<string, Price>([
    ['gpt-4o-mini', { input: 0.15, output: 0.6 }],
    ['free-model', { input: 0, output: 0 }],
]);
const usage = (model: string | null, prompt: number, completion: number, unsplit = 0): TokenUsage => ({
    model,
    prompt_tokens: prompt,
    completion_tokens: completion,
    unsplit_tokens: unsplit,
});

test('adds up the cost of priced tokens', () => {
    const spend = costOf([usage('gpt-4o-mini-2024-07-18', 1000, 500), usage('gpt-4o-mini', 1_000_000, 0)], prices);
    assert.ok(spend);
    assert.ok(Math.abs(spend.cost - (0.00045 + 0.15)) < 1e-12);
    assert.equal(spend.unpriced, false);
});

test('marks tokens it cannot price', () => {
    assert.deepEqual(costOf([usage('gpt-4o-mini', 1000, 500), usage('mystery-model', 10, 10)], prices), {
        cost: 0.00045,
        unpriced: true,
    });
    assert.deepEqual(costOf([usage(null, 5, 5)], prices), { cost: 0, unpriced: true });
    // Only a total was recorded, so it could be input or output
    assert.deepEqual(costOf([usage('gpt-4o-mini', 0, 0, 100)], prices), { cost: 0, unpriced: true });
    // A known price of zero is still a price
    assert.deepEqual(costOf([usage('free-model', 10, 10)], prices), { cost: 0, unpriced: false });
});

test('has no cost when no tokens were recorded', () => {
    assert.equal(costOf([], prices), null);
    assert.equal(costOf([usage('gpt-4o-mini', 0, 0)], prices), null);
});

test('shows costs in dollars, with + when part is unknown', () => {
    assert.equal(formatCost(null), '–');
    assert.equal(formatCost({ cost: 0, unpriced: false }), '$0.00');
    assert.equal(formatCost({ cost: 12.5, unpriced: false }), '$12.50');
    assert.equal(formatCost({ cost: 0.00045, unpriced: false }), '$0.00045');
    assert.equal(formatCost({ cost: 0.00045, unpriced: true }), '$0.00045+');
    assert.equal(formatCost({ cost: 0, unpriced: true }), 'Unknown');
});

// ---------- Providers for evals ----------

test('finds the eval provider from the model name', () => {
    assert.deepEqual(findProvider('gpt-4o-mini'), { provider: 'openai', model: 'gpt-4o-mini' });
    assert.deepEqual(findProvider('o3-mini'), { provider: 'openai', model: 'o3-mini' });
    assert.deepEqual(findProvider('ft:gpt-4o-mini:org::abc'), { provider: 'openai', model: 'ft:gpt-4o-mini:org::abc' });
    assert.deepEqual(findProvider(' google/gemini-3.8-flash'), { provider: 'gemini', model: 'gemini-3.8-flash' });
    assert.deepEqual(findProvider('models/gemma-3-27b-it'), { provider: 'gemini', model: 'gemma-3-27b-it' });
    assert.equal(findProvider('claude-sonnet-4-5'), null);
    assert.equal(findProvider(''), null);
    assert.ok(isProviderId('gemini'));
    assert.ok(!isProviderId('anthropic'));
    assert.ok(!isProviderId(undefined));
});

// ---------- Display helpers ----------

test('reads ClickHouse times as UTC', () => {
    assert.equal(parseUtc('2026-12-23 10:05:02.186').toISOString(), '2026-12-23T10:05:02.186Z');
});

test('builds filtered trace list links', () => {
    assert.equal(tracesUrl('user', 'a b&c'), '/traces?user=a+b%26c');
    assert.equal(tracesUrl('tag', 'prod'), '/traces?tag=prod');
});

test('indents stored JSON and leaves text alone', () => {
    assert.equal(prettyText('{"a":1}'), '{\n  "a": 1\n}');
    assert.equal(prettyText('"quoted"'), 'quoted');
    assert.equal(prettyText('plain text'), 'plain text');
    assert.equal(prettyText('{broken'), '{broken');
});

// ---------- Passwords and login limits ----------

test('hashes passwords with a salt and checks them', async () => {
    const hash = await hashPassword('correct horse');
    assert.match(hash, /^[0-9a-f]{32}:[0-9a-f]{128}$/);
    assert.notEqual(hash, await hashPassword('correct horse'));
    assert.equal(await verifyPassword('correct horse', hash), true);
    assert.equal(await verifyPassword('wrong horse', hash), false);
    // An unknown user still costs a full check, and never matches
    assert.equal(await verifyPassword('correct horse', undefined), false);
});

test('locks an email after 10 failed logins', () => {
    const email = `lock-${Date.now()}@example.test`;
    for (let i = 0; i < 9; i++) recordFailure(email);
    assert.equal(isLockedOut(email), false);
    recordFailure(email);
    assert.equal(isLockedOut(email), true);
    assert.equal(isLockedOut(`other-${email}`), false);
    clearFailures(email);
    assert.equal(isLockedOut(email), false);
});

test('reads login details safely', async () => {
    const read = (body: string) => readCredentials(new Request('http://x', { method: 'POST', body }));
    assert.deepEqual(await read('{"email":"  Me@Example.COM ","password":" p "}'), {
        email: 'me@example.com',
        password: ' p ',
        invite: '',
    });
    assert.deepEqual(await read('{"email":"a@b.c","password":"p","invite":"abc_-1"}'), { email: 'a@b.c', password: 'p', invite: 'abc_-1' });
    assert.deepEqual(await read('not json'), { email: '', password: '', invite: '' });
    assert.deepEqual(await read('{"email":5,"password":["x"],"invite":{}}'), { email: '', password: '', invite: '' });
});
