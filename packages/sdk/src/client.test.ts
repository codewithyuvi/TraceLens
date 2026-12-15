import assert from 'node:assert/strict';
import { afterEach, mock, test } from 'node:test';
import { init } from './client';

interface Request {
    second: number;
    names: string[];
}

const reply = (status: number, error?: string, headers?: Record<string, string>) =>
    new Response(JSON.stringify(error ? { error } : {}), { status, headers });

// Like a server that accepts the connection and then never answers
const hang = (signal: AbortSignal) =>
    new Promise<Response>((_, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason));
    });

// Runs the SDK against a stand-in server, on a clock that only moves when the test says so
function setup(
    answer: (names: string[], attempt: number, signal: AbortSignal) => Response | Promise<Response>
) {
    mock.timers.enable({ apis: ['setInterval', 'setTimeout', 'Date'] });

    const log: string[] = [];
    for (const level of ['warn', 'error'] as const) {
        mock.method(console, level, (message: string) => void log.push(message));
    }

    const requests: Request[] = [];
    const accepted: string[] = [];
    mock.method(globalThis, 'fetch', async (_url: string, options: RequestInit) => {
        const { events } = JSON.parse(String(options.body)) as {
            events: Array<{ data: { name: string } }>;
        };
        const names = events.map((event) => event.data.name);
        requests.push({ second: Date.now() / 1000, names });
        const res = await answer(names, requests.length, options.signal!);
        if (res.ok) accepted.push(...names);
        return res;
    });

    const client = init({ apiKey: 'tl_test', endpoint: 'http://ingest.test', flushIntervalMs: 1000 });
    const record = (...names: string[]) => {
        for (const name of names) client.trace({ name, input: name }).end();
    };
    return { client, record, requests, accepted, log };
}

// Lets pending requests finish without moving the clock
async function settle() {
    for (let i = 0; i < 10; i++) await new Promise((resolve) => setImmediate(resolve));
}

async function wait(seconds: number) {
    for (let i = 0; i < seconds; i++) {
        mock.timers.tick(1000);
        await settle();
    }
}

afterEach(() => {
    mock.restoreAll();
    mock.timers.reset();
});

test('sends accepted events once', async () => {
    const { record, requests, accepted, log } = setup(() => reply(202));
    record('a', 'b');
    await wait(10);
    assert.equal(requests.length, 1);
    assert.deepEqual(accepted, ['a', 'b']);
    assert.deepEqual(log, []);
});

const temporaryFailures: Array<[string, () => Response]> = [
    ['HTTP 429', () => reply(429)],
    ['HTTP 500', () => reply(500)],
    ['HTTP 503', () => reply(503)],
    [
        'ECONNREFUSED',
        () => {
            throw new TypeError('fetch failed', { cause: { code: 'ECONNREFUSED' } });
        },
    ],
];
for (const [reason, fail] of temporaryFailures) {
    test(`keeps events after ${reason} and sends them again`, async () => {
        const { record, requests, accepted, log } = setup((_, attempt) =>
            attempt === 1 ? fail() : reply(202)
        );
        record('a', 'b');
        await wait(1);
        assert.deepEqual(accepted, []);

        record('c');
        await wait(10);
        assert.equal(requests.length, 2);
        assert.deepEqual(accepted, ['a', 'b', 'c']);
        assert.equal(log.length, 1);
        assert.match(log[0], new RegExp(`2 event.*${reason}`));
    });
}

test('waits as long as the server asks in Retry-After', async () => {
    const { record, requests } = setup((_, attempt) =>
        attempt === 1 ? reply(429, 'Rate limit exceeded', { 'Retry-After': '45' }) : reply(202)
    );
    record('a');
    await wait(60);
    assert.deepEqual(requests.map((r) => r.second), [1, 46]);
});

test('waits longer after each failure, up to 30 seconds', async () => {
    const { record, requests } = setup(() => reply(503));
    record('a');
    await wait(100);
    assert.deepEqual(requests.map((r) => r.second), [1, 2, 4, 8, 16, 32, 62, 92]);
});

test('a full batch does not cut the wait short', async () => {
    const { record, requests } = setup(() => reply(503));
    record('a');
    await wait(1);
    for (let i = 0; i < 100; i++) record(`more-${i}`);
    await settle();
    assert.equal(requests.length, 1);
});

for (const status of [400, 401, 404]) {
    test(`does not resend events refused with HTTP ${status}`, async () => {
        const { record, requests, accepted, log } = setup((_, attempt) =>
            attempt === 1 ? reply(status, 'Not like this') : reply(202)
        );
        record('a', 'b');
        await wait(1);
        record('c');
        await wait(10);
        assert.equal(requests.length, 2);
        assert.deepEqual(accepted, ['c']);
        assert.equal(log.length, 1);
        assert.match(log[0], new RegExp(`Dropped 2 event.*HTTP ${status}: Not like this`));
    });
}

test('splits a batch that is too large and drops only the event that never fits', async () => {
    const { record, accepted, log } = setup((names) => reply(names.includes('huge') ? 413 : 202));
    record('a', 'b', 'huge', 'c', 'd', 'e');
    await wait(1);
    assert.deepEqual(accepted, ['a', 'b', 'c', 'd', 'e']);
    assert.equal(log.length, 1);
    assert.match(log[0], /Dropped 1 event.*HTTP 413/);
});

test('keeps what is left when the server fails halfway through a split batch', async () => {
    const { record, accepted } = setup((names, attempt) => {
        if (names.length > 2) return reply(413);
        return reply(attempt === 3 ? 503 : 202);
    });
    record('a', 'b', 'c', 'd');
    await wait(1);
    assert.deepEqual(accepted, ['a', 'b']);
    await wait(10);
    assert.deepEqual(accepted, ['a', 'b', 'c', 'd']);
});

test('drops the oldest events when too much is waiting', async () => {
    let down = true;
    const { client, accepted, requests, log } = setup(() => reply(down ? 503 : 202));
    const names = Array.from({ length: 30 }, (_, i) => `event-${i}`);
    for (const name of names) client.trace({ name, input: 'x'.repeat(1_000_000) }).end();
    await wait(3);
    down = false;
    await wait(30);

    assert.deepEqual(accepted, names.slice(-19)); // 19 of them fit in 20 MB
    assert.match(log.join('\n'), /Dropped the 11 oldest event/);
    // Nothing near 20 MB may go out in one request either
    assert.ok(requests.every((r) => r.names.length === 1));
});

test('an event that cannot become JSON does not hold up the others', async () => {
    const { client, record, accepted, log } = setup(() => reply(202));
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    record('a');
    client.trace({ name: 'circular', input: circular }).end();
    client.trace({ name: 'bigint', input: 1n }).end();
    record('b');
    await wait(10);
    assert.deepEqual(accepted, ['a', 'b']);
    assert.equal(log.length, 2);
    assert.match(log[0], /circular/);
    assert.match(log[1], /bigint/);
});

test('sends one request at a time, and flush() covers events queued meanwhile', async () => {
    let finishFirst = () => {};
    const { client, record, requests, accepted } = setup((_, attempt) =>
        attempt > 1
            ? reply(202)
            : new Promise((resolve) => {
                  finishFirst = () => resolve(reply(202));
              })
    );
    record('a');
    void client.flush();
    record('b');
    const flushed = client.flush();
    await wait(5);
    assert.equal(requests.length, 1);

    finishFirst();
    await flushed;
    assert.deepEqual(requests.map((r) => r.names), [['a'], ['b']]);
    assert.deepEqual(accepted, ['a', 'b']);
});

test('gives up on a request after 30 seconds and sends the events again', async () => {
    const { record, requests, accepted } = setup((_, attempt, signal) =>
        attempt === 1 ? hang(signal) : reply(202)
    );
    record('a');
    await wait(30);
    assert.equal(requests.length, 1);
    await wait(5);
    assert.equal(requests.length, 2);
    assert.deepEqual(accepted, ['a']);
});

test('shutdown tries again after a temporary failure', async () => {
    const { client, record, requests, accepted } = setup((_, attempt) =>
        reply(attempt < 3 ? 503 : 202)
    );
    record('a');
    const done = client.shutdown();
    await wait(3);
    await done;
    assert.deepEqual(requests.map((r) => r.second), [0, 1, 3]);
    assert.deepEqual(accepted, ['a']);
});

test('shutdown waits for a request that is already running', async () => {
    let finish = () => {};
    const { client, record, accepted } = setup(
        () =>
            new Promise((resolve) => {
                finish = () => resolve(reply(202));
            })
    );
    record('a');
    await wait(1);
    let isDone = false;
    const done = client.shutdown().then(() => void (isDone = true));
    await settle();
    assert.equal(isDone, false);

    finish();
    await done;
    assert.deepEqual(accepted, ['a']);
});

test('shutdown does not wait for a retry beyond its time limit', async () => {
    const { client, record, requests, log } = setup(() => reply(429, '', { 'Retry-After': '45' }));
    record('a', 'b');
    await client.shutdown(); // The clock stands still, so waiting would hang here
    assert.equal(requests.length, 1);
    assert.match(log.at(-1)!, /2 event.* unsent/);
});

test('shutdown cancels a request that hangs', async () => {
    const { client, record, requests, log } = setup((_, _attempt, signal) => hang(signal));
    record('a');
    await wait(1);
    const done = client.shutdown(5000);
    await wait(5);
    await done;
    assert.equal(requests.length, 1);
    assert.match(log.at(-1)!, /1 event.* unsent/);
});
