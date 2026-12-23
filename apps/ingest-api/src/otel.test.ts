import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spansToEvents } from './otel-events';
import { decodeProtobuf, encodeProtobufResponse, OtlpError, readSpans, type OtelSpan } from './otlp';

// ---------- A tiny protobuf writer, to build test exports ----------

const varint = (n: number | bigint) => {
    let v = BigInt(n);
    const out: number[] = [];
    while (v > 127n) {
        out.push(Number(v & 127n) | 128);
        v >>= 7n;
    }
    out.push(Number(v));
    return out;
};
const bytesField = (no: number, data: number[] | Buffer) => [...varint((no << 3) | 2), ...varint(data.length), ...data];
const str = (no: number, s: string) => bytesField(no, Buffer.from(s));
const fixed64 = (no: number, n: bigint) => {
    const b = Buffer.alloc(8);
    b.writeBigUInt64LE(n);
    return [...varint((no << 3) | 1), ...b];
};
const intField = (no: number, n: number) => [...varint(no << 3), ...varint(n)];
const kv = (key: string, value: number[]) => bytesField(9, [...str(1, key), ...bytesField(2, value)]);

function protobufExport() {
    const span = [
        ...bytesField(1, Buffer.from('0102030405060708090a0b0c0d0e0f10', 'hex')),
        ...bytesField(2, Buffer.from('1112131415161718', 'hex')),
        ...str(5, 'chat'),
        ...intField(6, 3), // kind, not read
        ...fixed64(7, 1_700_000_000_000_000_000n),
        ...fixed64(8, 1_700_000_000_250_000_000n),
        ...kv('gen_ai.request.model', str(1, 'gpt-4o-mini')),
        ...kv('gen_ai.usage.input_tokens', intField(3, 1000)),
        ...kv('gen_ai.usage.output_tokens', intField(3, 500)),
        ...kv('flag', intField(2, 1)),
        ...kv('ratio', [...varint((4 << 3) | 1), ...Buffer.from(new Float64Array([0.5]).buffer)]),
        ...kv('list', bytesField(5, [...bytesField(1, str(1, 'a')), ...bytesField(1, intField(3, 7))])),
        ...bytesField(15, [...str(2, 'boom'), ...intField(3, 2)]),
        ...fixed64(99, 1n), // unknown field, skipped
    ];
    const scopeSpans = [...bytesField(1, str(1, 'my-lib')), ...bytesField(2, span)];
    const resource = bytesField(1, [...str(1, 'service.name'), ...bytesField(2, str(1, 'svc'))]);
    return Buffer.from(bytesField(1, [...bytesField(1, resource), ...bytesField(2, scopeSpans)]));
}

test('reads a binary protobuf export', () => {
    const { spans, rejected } = readSpans(decodeProtobuf(protobufExport()));
    assert.equal(rejected, 0);
    assert.equal(spans.length, 1);
    const [s] = spans;
    assert.equal(s.traceId, '0102030405060708090a0b0c0d0e0f10');
    assert.equal(s.spanId, '1112131415161718');
    assert.equal(s.parentSpanId, undefined);
    assert.equal(s.name, 'chat');
    assert.equal(s.endNs - s.startNs, 250_000_000n);
    assert.deepEqual(s.attributes, {
        'gen_ai.request.model': 'gpt-4o-mini',
        'gen_ai.usage.input_tokens': 1000,
        'gen_ai.usage.output_tokens': 500,
        flag: true,
        ratio: 0.5,
        list: ['a', 7],
    });
    assert.deepEqual(s.status, { code: 2, message: 'boom' });
    assert.deepEqual(s.resource, { 'service.name': 'svc' });
    assert.equal(s.scope, 'my-lib');
});

test('refuses broken or deeply nested protobuf', () => {
    assert.throws(() => decodeProtobuf(Buffer.from([0x0a, 0x05, 0x01])), OtlpError);
    let value: number[] = str(1, 'x');
    for (let i = 0; i < 100; i++) value = bytesField(5, bytesField(1, value));
    const span = [...bytesField(1, Buffer.alloc(16, 1)), ...bytesField(2, Buffer.alloc(8, 1)), ...kv('deep', value)];
    const body = Buffer.from(bytesField(1, bytesField(2, bytesField(2, span))));
    assert.throws(() => decodeProtobuf(body), /nested too deeply/);
});

test('answers with the number of rejected spans', () => {
    assert.equal(encodeProtobufResponse(0, '').length, 0);
    assert.deepEqual([...encodeProtobufResponse(3, 'no')], [0x0a, 0x06, 0x08, 0x03, 0x12, 0x02, 0x6e, 0x6f]);
});

// ---------- JSON ----------

const T = 'aa'.repeat(16);
const jsonSpan = (fields: Record<string, unknown>) => ({ resourceSpans: [{ scopeSpans: [{ spans: [fields] }] }] });

test('reads JSON with hex or base64 ids, and counts spans without ids', () => {
    const { spans, rejected } = readSpans({
        resourceSpans: [{
            scopeSpans: [{
                spans: [
                    { traceId: T, spanId: 'bb'.repeat(8), parentSpanId: '', name: 'a', status: { code: 'STATUS_CODE_ERROR' } },
                    { traceId: Buffer.alloc(16, 0xcc).toString('base64'), spanId: Buffer.alloc(8, 0xdd).toString('base64'), parentSpanId: 'ee'.repeat(8) },
                    { traceId: '', spanId: 'bb'.repeat(8) },
                    { traceId: '0'.repeat(32), spanId: 'bb'.repeat(8) },
                ],
            }],
        }],
    });
    assert.equal(rejected, 2);
    assert.deepEqual(spans.map((s) => [s.traceId, s.spanId, s.parentSpanId, s.status.code]), [
        [T, 'bb'.repeat(8), undefined, 2],
        ['cc'.repeat(16), 'dd'.repeat(8), 'ee'.repeat(8), 0],
    ]);
    assert.throws(() => readSpans(null as never), OtlpError);
});

// ---------- Turning spans into TraceLens events ----------

let next = 0;
function span(attributes: Record<string, unknown>, extra: Partial<OtelSpan> = {}): OtelSpan {
    return {
        traceId: T,
        spanId: (++next).toString(16).padStart(16, '0'),
        name: 'span',
        startNs: 1_700_000_000_000_000_000n,
        endNs: 1_700_000_001_500_000_000n,
        attributes,
        events: [],
        status: { code: 0, message: '' },
        resource: { 'service.name': 'svc' },
        scope: 'lib',
        ...extra,
    };
}
const only = (events: ReturnType<typeof spansToEvents>, kind: string) => events.filter((e) => e.kind === kind).map((e) => e.data);

test('a root AI call becomes a trace and a generation step', () => {
    const events = spansToEvents([
        span({
            'gen_ai.request.model': 'gpt-4o-mini',
            'gen_ai.response.model': 'gpt-4o-mini-2024-07-18',
            'gen_ai.usage.input_tokens': 10,
            'gen_ai.usage.output_tokens': 5,
            'gen_ai.input.messages': JSON.stringify([
                { role: 'user', parts: [{ type: 'text', content: 'First' }] },
                { role: 'assistant', parts: [{ type: 'text', content: 'Ok' }] },
                { role: 'user', parts: [{ type: 'text', content: 'Second' }] },
            ]),
            'gen_ai.output.messages': JSON.stringify([{ role: 'assistant', parts: [{ type: 'text', content: 'Answer' }] }]),
            'tracelens.user.id': 'u1',
            'tracelens.tags': ['a', 'b'],
            'app.version': '2',
        }),
    ]);
    const [step] = only(events, 'observation');
    const [trace] = only(events, 'trace');
    assert.equal(step.type, 'generation');
    assert.equal(step.model, 'gpt-4o-mini-2024-07-18');
    assert.deepEqual([step.promptTokens, step.completionTokens, step.totalTokens], [10, 5, 15]);
    assert.equal(step.output, 'Answer');
    assert.equal(step.latencyMs, 1500);
    assert.deepEqual(step.metadata, {
        'gen_ai.request.model': 'gpt-4o-mini',
        'gen_ai.response.model': 'gpt-4o-mini-2024-07-18',
        'gen_ai.usage.input_tokens': 10,
        'gen_ai.usage.output_tokens': 5,
        'app.version': '2',
        'service.name': 'svc',
        'otel.scope': 'lib',
    });
    assert.equal(trace.input, 'Second');
    assert.equal(trace.output, 'Answer');
    assert.equal(trace.userId, 'u1');
    assert.deepEqual(trace.tags, ['a', 'b']);
    assert.equal(trace.totalTokens, 15);
    assert.equal(trace.timestamp, '2023-11-14T22:13:20.000Z');
});

test('a plain root span is only a trace, and its children keep their parents', () => {
    const root = span({ 'input.value': 'Question', 'output.value': 'Reply', 'session.id': 's1' }, { name: 'pipeline' });
    const child = span(
        { 'openinference.span.kind': 'LLM', 'llm.model_name': 'gpt-4o', 'llm.token_count.prompt': 4, 'llm.token_count.completion': 2, 'llm.token_count.total': 6,
          'llm.input_messages.0.message.role': 'user', 'llm.input_messages.0.message.content': 'Hi',
          'llm.output_messages.0.message.role': 'assistant', 'llm.output_messages.0.message.content': 'Hello' },
        { parentSpanId: root.spanId }
    );
    const tool = span({ 'openinference.span.kind': 'TOOL', 'tag.tags': ['x'] }, { parentSpanId: child.spanId });
    const events = spansToEvents([child, tool, root]);
    const steps = only(events, 'observation');
    const [trace] = only(events, 'trace');
    assert.deepEqual(steps.map((s) => [s.type, s.parentSpanId]), [['generation', root.spanId], ['tool', child.spanId]]);
    assert.deepEqual(steps[0].input, [{ role: 'user', content: 'Hi' }]);
    assert.equal(steps[0].output, 'Hello');
    assert.deepEqual([trace.name, trace.input, trace.output, trace.sessionId, trace.totalTokens], ['pipeline', 'Question', 'Reply', 's1', 6]);
    assert.deepEqual(trace.tags, ['x']);
});

test('reads OpenLLMetry, older gen_ai events and Vercel AI SDK names', () => {
    const openllmetry = span({
        'gen_ai.request.model': 'gpt-4o', 'gen_ai.usage.prompt_tokens': 3, 'gen_ai.usage.completion_tokens': 1, 'llm.usage.total_tokens': 4,
        'gen_ai.prompt.0.role': 'user', 'gen_ai.prompt.0.content': 'Q', 'gen_ai.completion.0.role': 'assistant', 'gen_ai.completion.0.content': 'A',
    }, { parentSpanId: 'ff'.repeat(8) });
    const events = span({ 'gen_ai.request.model': 'gpt-4o' }, {
        parentSpanId: 'ff'.repeat(8),
        events: [
            { name: 'gen_ai.user.message', attributes: { content: 'Hello' } },
            { name: 'gen_ai.choice', attributes: { index: 0, message: JSON.stringify({ role: 'assistant', content: 'Hi!' }) } },
        ],
    });
    const vercel = span({ 'ai.model.id': 'gemini-3.5-flash-lite', 'ai.prompt.messages': '[{"role":"user","content":"Ping"}]', 'ai.response.text': 'Pong', 'ai.usage.promptTokens': 2, 'ai.usage.completionTokens': 1 }, { parentSpanId: 'ff'.repeat(8) });
    const steps = only(spansToEvents([openllmetry, events, vercel]), 'observation');
    assert.deepEqual(steps.map((s) => [s.model, s.input, s.output, s.totalTokens]), [
        ['gpt-4o', [{ role: 'user', content: 'Q' }], 'A', 4],
        ['gpt-4o', [{ role: 'user', content: 'Hello' }], 'Hi!', 0],
        ['gemini-3.5-flash-lite', [{ role: 'user', content: 'Ping' }], 'Pong', 3],
    ]);
});

test('marks failures and keeps a tool call answer whole', () => {
    const failed = span({ 'llm.invocation_parameters': '{"model":"gpt-4o"}' }, {
        status: { code: 2, message: '' },
        events: [{ name: 'exception', attributes: { 'exception.message': 'Timed out' } }],
    });
    const toolCall = { role: 'assistant', tool_calls: [{ id: '1', function: { name: 'f' } }] };
    const tools = span({ 'gen_ai.request.model': 'gpt-4o', 'gen_ai.output.messages': JSON.stringify([toolCall]) }, { parentSpanId: 'ff'.repeat(8) });
    const [failedStep, toolStep] = only(spansToEvents([failed, tools]), 'observation');
    assert.deepEqual([failedStep.status, failedStep.output, failedStep.model], ['error', 'Timed out', 'gpt-4o']);
    assert.deepEqual(toolStep.output, [toolCall]);
});

test('ignores unsafe attribute paths', () => {
    const [step] = only(spansToEvents([span({ 'gen_ai.request.model': 'm', 'gen_ai.prompt.0.__proto__.polluted': 'yes' })]), 'observation');
    assert.equal(({} as Record<string, unknown>).polluted, undefined);
    assert.ok(Array.isArray(step.input) || step.input === undefined);
});
