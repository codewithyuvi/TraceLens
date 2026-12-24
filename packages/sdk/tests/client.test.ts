import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, test } from 'node:test';
import { init } from '../src/index';

// A stand-in for the ingest API that answers every request the same way
async function server(status: number, body: string) {
    const requests: unknown[] = [];
    const srv = http.createServer((req, res) => {
        let data = '';
        req.on('data', (chunk) => (data += chunk));
        req.on('end', () => {
            requests.push(JSON.parse(data || '{}'));
            res.writeHead(status, { 'Content-Type': 'application/json' }).end(body);
        });
    });
    await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', resolve));
    after(() => srv.close());
    return { endpoint: `http://127.0.0.1:${(srv.address() as AddressInfo).port}`, requests };
}

// Sends one trace and returns what the SDK logged
async function sendOneTrace(endpoint: string) {
    const logged: string[] = [];
    const original = console.error;
    console.error = (...args: unknown[]) => void logged.push(args.map(String).join(' '));
    try {
        const client = init({ apiKey: 'tl_test', endpoint, flushIntervalMs: 60_000 });
        client.trace({ name: 'chat', input: 'Hi' }).end({ output: 'Hello' });
        await client.flush();
        await client.shutdown(1000);
    } finally {
        console.error = original;
    }
    return logged;
}

test("a refused batch is logged with the server's reason", async () => {
    const { endpoint, requests } = await server(
        400,
        JSON.stringify({ error: '1 event is not valid, so none were accepted. First: events[0].data.timestamp is required' })
    );
    const logged = await sendOneTrace(endpoint);
    assert.equal(requests.length, 1); // Not sent again: it would fail the same way
    assert.deepEqual(logged, [
        '[tracelens] Server rejected 1 events (HTTP 400): 1 event is not valid, so none were accepted. First: events[0].data.timestamp is required',
    ]);
});

test('a wrong API key is logged with the reason too', async () => {
    const { endpoint } = await server(401, JSON.stringify({ error: 'Invalid API key' }));
    assert.deepEqual(await sendOneTrace(endpoint), ['[tracelens] Server rejected 1 events (HTTP 401): Invalid API key']);
});

test('an answer without a reason is logged as before', async () => {
    const { endpoint } = await server(403, 'Forbidden');
    assert.deepEqual(await sendOneTrace(endpoint), ['[tracelens] Server rejected 1 events (HTTP 403)']);
});

test('a long reason is cut to 500 characters', async () => {
    const { endpoint } = await server(400, JSON.stringify({ error: 'x'.repeat(2000) }));
    const [line] = await sendOneTrace(endpoint);
    assert.equal(line, `[tracelens] Server rejected 1 events (HTTP 400): ${'x'.repeat(500)}`);
});

test('an accepted batch logs nothing', async () => {
    const { endpoint, requests } = await server(202, JSON.stringify({ accepted: 1 }));
    assert.deepEqual(await sendOneTrace(endpoint), []);
    assert.equal(requests.length, 1);
});
