import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, test } from 'node:test';
import { gunzipSync } from 'node:zlib';
import { createLogger, flushErrorReports, requestIdFrom, setLogOutput, startErrorTracking, withRequestId, type Level } from './log';

// A stand-in error tracker: it takes what the Sentry SDK sends, as Sentry or GlitchTip would
const received: any[] = [];
const tracker = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
        let body = Buffer.concat(chunks);
        if (req.headers['content-encoding'] === 'gzip') body = gunzipSync(body);
        // An envelope: a header line, then item header and item lines
        const lines = body.toString('utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
        for (let i = 1; i < lines.length; i += 2) if (lines[i].type === 'event') received.push(lines[i + 1]);
        res.writeHead(200).end('{}');
    });
});

const lines: { line: string; level: Level }[] = [];
const log = createLogger('test-app');

before(async () => {
    await new Promise<void>((resolve) => tracker.listen(0, '127.0.0.1', resolve));
    setLogOutput((line, level) => lines.push({ line, level }));
    process.env.LOG_FORMAT = 'json';
});
after(() => tracker.close());

const lastLog = () => JSON.parse(lines[lines.length - 1].line);

test('logs one JSON object a line, with the time, level, app and request id', () => {
    withRequestId('req-abc-12345', () => log.info('Saved', { traces: 3 }));
    const entry = lastLog();
    assert.equal(entry.level, 'info');
    assert.equal(entry.service, 'test-app');
    assert.equal(entry.msg, 'Saved');
    assert.equal(entry.requestId, 'req-abc-12345');
    assert.equal(entry.traces, 3);
    assert.ok(!Number.isNaN(Date.parse(entry.time)));
});

test('the request id follows the request through awaits', async () => {
    await withRequestId('req-async-123', async () => {
        await new Promise((r) => setTimeout(r, 5));
        log.warn('Slow');
    });
    assert.equal(lastLog().requestId, 'req-async-123');
    log.info('Outside');
    assert.equal(lastLog().requestId, undefined);
});

test('errors are logged with their name, message and stack', () => {
    log.error('Kafka refused', { err: new TypeError('broker down') });
    const entry = lastLog();
    assert.equal(lines[lines.length - 1].level, 'error');
    assert.equal(entry.err.type, 'TypeError');
    assert.equal(entry.err.message, 'broker down');
    assert.match(entry.err.stack, /broker down/);
});

test('LOG_LEVEL hides the levels below it', () => {
    const count = lines.length;
    process.env.LOG_LEVEL = 'warn';
    log.info('hidden');
    log.warn('shown');
    delete process.env.LOG_LEVEL;
    assert.equal(lines.length, count + 1);
});

test('plain text when LOG_FORMAT is text, as in development', () => {
    process.env.LOG_FORMAT = 'text';
    withRequestId('req-text-1234', () => log.info('Listening', { port: 4000 }));
    process.env.LOG_FORMAT = 'json';
    assert.match(lines[lines.length - 1].line, /^\d\d:\d\d:\d\d INFO  \[test-app\] Listening requestId=req-text-1234 port=4000$/);
});

test('a request id from the proxy is kept; anything else gets a new one', () => {
    assert.equal(requestIdFrom('0f9c2d1e-7b3a-4c5d-9e8f-1a2b3c4d5e6f'), '0f9c2d1e-7b3a-4c5d-9e8f-1a2b3c4d5e6f');
    for (const bad of [undefined, null, '', 'short', 'has spaces in it', 'x'.repeat(200), '<script>alert(1)</script>']) {
        assert.match(requestIdFrom(bad), /^[0-9a-f-]{36}$/);
    }
});

test('without SENTRY_DSN, errors are only logged', async () => {
    delete process.env.SENTRY_DSN;
    assert.equal(startErrorTracking('test-app'), false);
    log.error('Not sent', { err: new Error('local only') });
    await flushErrorReports();
    assert.equal(received.length, 0);
});

test('with SENTRY_DSN, an error reaches the tracker with its request id', async () => {
    process.env.SENTRY_DSN = `http://publickey@127.0.0.1:${(tracker.address() as AddressInfo).port}/1`;
    assert.equal(startErrorTracking('test-app'), true);

    withRequestId('req-sent-12345', () => log.error('Failed to publish to Kafka', { err: new Error('broker down'), events: 4 }));
    log.error('Events went to the dead-letter topic', { requestIds: ['req-a-123456', 'req-b-123456', 'req-a-123456'], count: 3 });
    log.error('Logged but not reported', { err: new Error('quiet'), report: false });
    log.warn('A warning is not reported');
    await flushErrorReports();

    assert.equal(received.length, 2);
    const [kafka, dead] = received;
    assert.equal(kafka.exception.values[0].value, 'broker down');
    assert.equal(kafka.tags.request_id, 'req-sent-12345');
    assert.equal(kafka.tags.service, 'test-app');
    assert.deepEqual(kafka.contexts.details, { message: 'Failed to publish to Kafka', events: 4 });
    // Nothing from requests, and no variable values from the stack
    assert.equal(kafka.request, undefined);
    assert.equal(kafka.user, undefined);
    assert.ok(kafka.exception.values[0].stacktrace.frames.every((f: { vars?: unknown }) => f.vars === undefined));

    // A worker batch mixes requests: every one is listed, once
    assert.equal(dead.message, 'Events went to the dead-letter topic');
    assert.equal(dead.tags.request_id, 'req-a-123456');
    assert.equal(dead.tags.request_count, '2');
    assert.deepEqual(dead.contexts.requests.ids, ['req-a-123456', 'req-b-123456']);
});
