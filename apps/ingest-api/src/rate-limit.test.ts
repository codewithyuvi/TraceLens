import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRateLimiter, createSharedRateLimiter, limitFromEnv, type CounterStore } from './rate-limit';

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

// A store shared by several limiters, as Redis is shared by several servers
function sharedStore() {
    const counts = new Map<string, number>();
    let down = false;
    const store: CounterStore = {
        async hit(key) {
            if (down) throw new Error('connect ECONNREFUSED');
            counts.set(key, (counts.get(key) ?? 0) + 1);
            return { count: counts.get(key)!, resetMs: 42_500 };
        },
    };
    return { store, counts, setDown: (value: boolean) => (down = value) };
}

test('two servers using one store enforce one limit together', async () => {
    const { store, counts } = sharedStore();
    const serverA = createSharedRateLimiter({ name: 'project', limit: 3, store });
    const serverB = createSharedRateLimiter({ name: 'project', limit: 3, store });

    assert.equal(await serverA('p1'), 0);
    assert.equal(await serverB('p1'), 0);
    assert.equal(await serverA('p1'), 0);
    // The fourth request is over the limit, whichever server gets it
    assert.equal(await serverB('p1'), 43);
    assert.equal(await serverA('p1'), 43);
    assert.deepEqual([...counts.keys()], ['tracelens:rate:project:p1']);
});

test('keeps counting in the process while the store is down, and says so once', async () => {
    const { store, setDown } = sharedStore();
    const warnings: string[] = [];
    const take = createSharedRateLimiter({ name: 'ip', limit: 2, store, warn: (m) => warnings.push(m), now: () => 0 });

    setDown(true);
    assert.equal(await take('1.2.3.4'), 0);
    assert.equal(await take('1.2.3.4'), 0);
    assert.equal(await take('1.2.3.4'), 60);
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /Redis is unreachable \(connect ECONNREFUSED\): counting ip rate limits in this process only/);

    setDown(false);
    assert.equal(await take('1.2.3.4'), 0);
    assert.equal(warnings.length, 2);
    assert.match(warnings[1], /Redis is back/);
});

test('without a store, counts in the process', async () => {
    const take = createSharedRateLimiter({ name: 'ip', limit: 1, now: () => 0 });
    assert.equal(await take('a'), 0);
    assert.equal(await take('a'), 60);
});
