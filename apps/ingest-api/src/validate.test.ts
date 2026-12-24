import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spansToEvents } from './otel-events';
import { checkEvent, checkEvents, describeProblems } from './validate';

const now = '2026-01-31T12:00:00.000Z';

// As the JavaScript SDK sends them
const jsTrace = {
    kind: 'trace',
    data: {
        traceId: 't1',
        name: 'chat',
        userId: 'u1',
        input: 'Hi',
        output: { text: 'Hello' },
        metadata: { app: 'demo' },
        tags: ['a'],
        status: 'ok',
        totalTokens: 15,
        latencyMs: 120,
        timestamp: now,
    },
};
const jsStep = {
    kind: 'observation',
    data: {
        spanId: 's1',
        traceId: 't1',
        type: 'generation',
        name: 'openai',
        model: 'gpt-4o-mini',
        input: [{ role: 'user', content: 'Hi' }],
        output: 'Hello',
        promptTokens: 10,
        completionTokens: 5,
        totalTokens: 15,
        status: 'ok',
        startTime: now,
        endTime: now,
        latencyMs: 100,
    },
};
// The Python SDK leaves out empty fields and measures time with decimals
const pythonTrace = { kind: 'trace', data: { traceId: 't2', name: 'chat', status: 'error', totalTokens: 0, latencyMs: 12.345, timestamp: now } };
const pythonStep = {
    kind: 'observation',
    data: { spanId: 's2', traceId: 't2', parentSpanId: 's0', type: 'span', name: 'search', promptTokens: 0, completionTokens: 0, totalTokens: 0, status: 'ok', startTime: now, endTime: now, latencyMs: 0.5 },
};

const fields = (event: unknown) => checkEvent(event, 0).map((p) => `${p.field}: ${p.message}`);
const withData = (event: { kind: string; data: Record<string, unknown> }, data: Record<string, unknown>) => ({
    kind: event.kind,
    data: { ...event.data, ...data },
});

test('events the SDKs send are valid', () => {
    assert.deepEqual(checkEvents([jsTrace, jsStep, pythonTrace, pythonStep]), []);
});

test('events built from OpenTelemetry spans are valid', () => {
    const span = (extra: object) => ({
        traceId: '0102030405060708090a0b0c0d0e0f10',
        spanId: '1112131415161718',
        name: 'chat',
        startNs: 1_700_000_000_000_000_000n,
        endNs: 1_700_000_001_500_000_000n,
        attributes: { 'gen_ai.request.model': 'gpt-4o', 'gen_ai.usage.input_tokens': 4, 'tracelens.tags': ['x'] },
        events: [],
        status: { code: 2, message: 'boom' },
        resource: { 'service.name': 'svc' },
        scope: 'lib',
        ...extra,
    });
    const events = spansToEvents([span({}), span({ spanId: '2122232425262728', parentSpanId: '1112131415161718', name: 'tool' })]);
    assert.equal(events.length, 3);
    assert.deepEqual(checkEvents(events), []);
});

test('null optional fields are fine, and unknown fields are ignored', () => {
    assert.deepEqual(fields(withData(jsTrace, { userId: null, sessionId: null, tags: null, extra: 1 })), []);
    assert.deepEqual(fields(withData(jsStep, { model: null, parentSpanId: null })), []);
});

test('the kind and data must be there', () => {
    assert.deepEqual(fields(null), [': must be an object with kind and data']);
    assert.deepEqual(fields({ kind: 'span', data: {} }), ['kind: must be "trace" or "observation"']);
    assert.deepEqual(fields({ kind: 'trace' }), ['data: must be an object']);
    assert.deepEqual(fields({ kind: 'trace', data: [] }), ['data: must be an object']);
});

test('ids, names and timestamps are required', () => {
    assert.deepEqual(fields({ kind: 'trace', data: {} }), [
        'data.traceId: is required',
        'data.name: is required',
        'data.timestamp: is required',
    ]);
    assert.deepEqual(fields({ kind: 'observation', data: { traceId: 't1' } }), [
        'data.spanId: is required',
        'data.name: is required',
        'data.startTime: is required',
        'data.endTime: is required',
    ]);
    assert.deepEqual(fields(withData(jsTrace, { traceId: '  ', name: '' })), [
        'data.traceId: must be a non-empty string',
        'data.name: must be a non-empty string',
    ]);
    assert.deepEqual(fields(withData(jsTrace, { traceId: 42 })), ['data.traceId: must be a non-empty string']);
    assert.deepEqual(fields(withData(jsTrace, { traceId: 'x'.repeat(257) })), ['data.traceId: must be at most 256 characters']);
});

test('timestamps must be ISO dates with a time zone, in the range ClickHouse stores', () => {
    for (const ok of ['2026-01-31T12:00:00Z', '2026-01-31T12:00Z', '2026-01-31T17:30:00.123456+05:30', '2026-01-31T12:00:00-0800']) {
        assert.deepEqual(fields(withData(jsTrace, { timestamp: ok })), [], ok);
    }
    const format = 'data.timestamp: must be an ISO 8601 date and time with a time zone, such as 2026-01-31T12:00:00.000Z';
    for (const bad of ['yesterday', '2026-01-31', '2026-01-31T12:00:00', '2026-01-31 12:00:00Z', 1769860800000]) {
        assert.deepEqual(fields(withData(jsTrace, { timestamp: bad })), [format], String(bad));
    }
    for (const unreal of ['2026-02-30T12:00:00Z', '2026-13-01T12:00:00Z', '2026-01-31T25:00:00Z']) {
        assert.deepEqual(fields(withData(jsTrace, { timestamp: unreal })), ['data.timestamp: is not a real date'], unreal);
    }
    assert.deepEqual(fields(withData(jsTrace, { timestamp: '2028-02-29T12:00:00Z' })), []); // A leap day
    assert.deepEqual(fields(withData(jsTrace, { timestamp: '1899-12-31T23:00:00Z' })), [
        'data.timestamp: must be between the years 1900 and 2299',
    ]);
    assert.deepEqual(fields(withData(jsStep, { endTime: '2300-01-01T00:00:00Z' })), ['data.endTime: must be between the years 1900 and 2299']);
});

test('numbers, statuses, types and lists are checked when sent', () => {
    assert.deepEqual(
        fields(withData(jsStep, { promptTokens: -1, completionTokens: 1.5, totalTokens: '15', latencyMs: Infinity })),
        [
            'data.promptTokens: must be a whole number, 0 or more',
            'data.completionTokens: must be a whole number, 0 or more',
            'data.totalTokens: must be a whole number, 0 or more',
            'data.latencyMs: must be a number, 0 or more',
        ]
    );
    assert.deepEqual(fields(withData(jsStep, { totalTokens: 2 ** 32 })), ['data.totalTokens: must be a whole number, 0 or more']);
    assert.deepEqual(fields(withData(jsStep, { type: 'llm', status: 'failed' })), [
        'data.type: must be one of: span, generation, tool, retrieval',
        'data.status: must be one of: ok, error',
    ]);
    assert.deepEqual(fields(withData(jsTrace, { tags: ['a', 1], metadata: 'x', userId: 7 })), [
        'data.userId: must be a string',
        'data.metadata: must be an object',
        'data.tags: must be a list of strings',
    ]);
});

test('the 400 answer says which events and fields are wrong', () => {
    const problems = checkEvents([jsTrace, { kind: 'trace', data: { traceId: 't3', name: 'x' } }, jsStep, { kind: 'nope' }]);
    const answer = describeProblems(problems);
    assert.equal(answer.error, '2 events are not valid, so none were accepted. First: events[1].data.timestamp is required');
    assert.deepEqual(answer.problems, [
        { event: 1, field: 'data.timestamp', problem: 'events[1].data.timestamp is required' },
        { event: 3, field: 'kind', problem: 'events[3].kind must be "trace" or "observation"' },
    ]);
    assert.equal(answer.moreProblems, 0);

    const many = checkEvents(Array.from({ length: 30 }, () => ({ kind: 'trace', data: {} })));
    const capped = describeProblems(many);
    assert.equal(capped.problems.length, 20);
    assert.equal(capped.moreProblems, 70);
    assert.match(capped.error, /^30 events are not valid/);
    assert.equal(describeProblems(checkEvents([null])).error, '1 event is not valid, so none were accepted. First: events[0] must be an object with kind and data');
});
