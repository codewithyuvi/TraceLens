import assert from 'node:assert/strict';
import { test } from 'node:test';
import { redact, redactEvent, redactText } from './redact';

// Built from pieces so secret scanners do not flag this file
const fakeKey = (prefix: string, length: number) => prefix + 'a1'.repeat(length / 2);

test('removes keys and tokens from text', () => {
    for (const secret of [
        fakeKey('sk-', 24),
        fakeKey('tl_', 32),
        fakeKey('ghp_', 36),
        ['eyJhbGciOi', 'eyJzdWIiOi', 'c2lnbmF0dXJl'].join('.'),
    ]) {
        assert.ok(!redactText(`use ${secret} now`).includes(secret), secret);
    }
    assert.equal(redactText(`Bearer ${'x1'.repeat(12)}`), 'Bearer [REDACTED_TOKEN]');
    const pem = ['-----BEGIN PRIVATE KEY-----', 'MIIabc', '-----END PRIVATE KEY-----'].join('\n');
    assert.equal(redactText(pem), '[REDACTED_PRIVATE_KEY]');
});

test('removes emails and card numbers', () => {
    assert.equal(redactText('mail jane.doe+x@mail.example.co.in.'), 'mail [REDACTED_EMAIL].');
    assert.equal(redactText('card 4111 1111 1111 1111 ok'), 'card [REDACTED_CARD] ok');
});

test('leaves ordinary text and numbers alone', () => {
    for (const text of [
        'What is Kafka?',
        'timestamp 1797166244925, order 4111111111111112',
        'Bearer of bad news',
        'the price is 3.14159265358979',
    ]) {
        assert.equal(redactText(text), text);
    }
});

test('hides secret fields in objects but keeps token counts', () => {
    assert.deepEqual(
        redact({ user: { Password: 'p', 'api-key': 'k' }, totalTokens: 12, docs: ['a@b.io'] }),
        {
            user: { Password: '[REDACTED]', 'api-key': '[REDACTED]' },
            totalTokens: 12,
            docs: ['[REDACTED_EMAIL]'],
        }
    );
});

test('changes only free-form fields of an event', () => {
    const event = { kind: 'trace', data: { userId: 'a@b.io', input: 'a@b.io', latencyMs: 5 } };
    assert.deepEqual(redactEvent(event).data, {
        userId: 'a@b.io',
        input: '[REDACTED_EMAIL]',
        latencyMs: 5,
    });
    assert.equal(event.data.input, 'a@b.io');
});

test('stays fast on large hostile input', () => {
    const inputs = ['a', 'a.', '1 ', 'eyJ', 'sk-', 'a@a.', '-----BEGIN PRIVATE KEY-----'].map((unit) =>
        unit.repeat(Math.ceil(2_000_000 / unit.length))
    );
    const start = Date.now();
    for (const input of inputs) redactText(input);
    assert.ok(Date.now() - start < 10_000, `took ${Date.now() - start} ms`);
});
