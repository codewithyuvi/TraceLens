import assert from 'node:assert/strict';
import { test } from 'node:test';
import { envelopeUrl, forwardEnvelope, TunnelError } from './error-tunnel';

const DSN = 'https://publickey@errors.example.test/42';
const report = (dsn: string) => Buffer.from(`${JSON.stringify({ dsn, sent_at: '2026-12-31T00:00:00Z' })}\n{"type":"event"}\n{"message":"boom"}\n`);

function recorder(status = 200) {
    const calls: { url: string; body: string }[] = [];
    const send = (async (url: string, init: { body: Uint8Array }) => {
        calls.push({ url, body: Buffer.from(init.body).toString('utf8') });
        return new Response('{}', { status });
    }) as unknown as typeof fetch;
    return { calls, send };
}

test("reports go to the tracker's envelope address, also when it's served under a path", () => {
    assert.equal(envelopeUrl(DSN), 'https://errors.example.test/api/42/envelope/');
    assert.equal(envelopeUrl('http://key@glitchtip.internal:8000/errors/7'), 'http://glitchtip.internal:8000/errors/api/7/envelope/');
});

test('a report for the tracker in SENTRY_DSN is sent on unchanged', async () => {
    const { calls, send } = recorder(200);
    assert.equal(await forwardEnvelope(report(DSN), DSN, send), 200);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, 'https://errors.example.test/api/42/envelope/');
    assert.equal(calls[0].body, report(DSN).toString('utf8'));
});

test('a report naming any other tracker or project is refused, so this is no open relay', async () => {
    const { calls, send } = recorder();
    for (const other of ['https://publickey@evil.example.test/42', 'https://publickey@errors.example.test/43', 'http://publickey@errors.example.test/42']) {
        await assert.rejects(forwardEnvelope(report(other), DSN, send), (err: TunnelError) => err.status === 403);
    }
    assert.equal(calls.length, 0);
});

test('anything that is not a report is refused, and nothing is sent when tracking is off', async () => {
    const { calls, send } = recorder();
    await assert.rejects(forwardEnvelope(Buffer.from('hello'), DSN, send), (err: TunnelError) => err.status === 400);
    await assert.rejects(forwardEnvelope(report(DSN), undefined, send), (err: TunnelError) => err.status === 404);
    assert.equal(calls.length, 0);
});
