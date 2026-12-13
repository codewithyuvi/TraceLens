import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRateLimiter, limitFromEnv } from './rate-limit';

test('blocks after the limit and recovers in the next window', () => {
    let time = 0;
    const take = createRateLimiter(2, 60_000, () => time);

    assert.equal(take('a'), 0);
    assert.equal(take('a'), 0);
    assert.equal(take('a'), 60);
    time = 45_000;
    assert.equal(take('a'), 15);
    time = 60_000;
    assert.equal(take('a'), 0);
});

test('counts each key separately', () => {
    const take = createRateLimiter(1, 60_000, () => 0);
    assert.equal(take('a'), 0);
    assert.equal(take('b'), 0);
    assert.notEqual(take('a'), 0);
});

test('ignores invalid limits from the environment', () => {
    for (const bad of [undefined, '', '0', '-5', '1.5', 'abc']) {
        assert.equal(limitFromEnv(bad, 100), 100);
    }
    assert.equal(limitFromEnv('7', 100), 7);
});
