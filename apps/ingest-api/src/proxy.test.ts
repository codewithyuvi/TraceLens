import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import express from 'express';
import { trustProxy } from './proxy';

// What req.ip is for one request, with this TRUST_PROXY setting and these headers
async function clientAddress(setting: string | undefined, headers: Record<string, string> = {}) {
    const app = express();
    app.set('trust proxy', trustProxy(setting));
    app.get('/', (req, res) => {
        res.send(req.ip);
    });
    const server = app.listen(0);
    await new Promise((resolve) => server.once('listening', resolve));
    try {
        const { port } = server.address() as AddressInfo;
        return await (await fetch(`http://127.0.0.1:${port}/`, { headers })).text();
    } finally {
        server.close();
    }
}

test('trusts no proxy unless told to', () => {
    assert.equal(trustProxy(undefined), false);
    assert.equal(trustProxy(''), false);
    assert.equal(trustProxy('false'), false);
});

test('reads a number of proxies, or their addresses', () => {
    assert.equal(trustProxy('1'), 1);
    assert.equal(trustProxy(' 2 '), 2);
    assert.equal(trustProxy('10.0.0.0/8, uniquelocal'), '10.0.0.0/8, uniquelocal');
});

test('refuses to trust every proxy, which would let any client fake its address', () => {
    assert.throws(() => trustProxy('true'), /TRUST_PROXY/);
});

test('without a trusted proxy, a client cannot choose its address', async () => {
    const ip = await clientAddress(undefined, { 'X-Forwarded-For': '203.0.113.9' });
    assert.notEqual(ip, '203.0.113.9');
    assert.match(ip, /127\.0\.0\.1/);
});

test('behind one proxy, uses the address the proxy saw', async () => {
    assert.equal(await clientAddress('1', { 'X-Forwarded-For': '203.0.113.9' }), '203.0.113.9');
});

test('behind one proxy, ignores addresses a client adds itself', async () => {
    // The client sent "6.6.6.6"; the proxy appended the address it really came from
    assert.equal(await clientAddress('1', { 'X-Forwarded-For': '6.6.6.6, 203.0.113.9' }), '203.0.113.9');
});
