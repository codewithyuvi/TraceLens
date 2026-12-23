import type { OtelSpan } from './otlp';

// Turns OpenTelemetry spans into TraceLens events, the same ones the SDK sends.
// A span with no parent becomes a trace. Every other span becomes a step of its trace,
// and so does a root span that is itself an AI call, a tool or a retrieval.
//
// AI details are read from the attribute names of the common libraries:
// OpenTelemetry's gen_ai.* conventions, OpenInference (llm.*, input.value),
// OpenLLMetry (gen_ai.prompt.0.content) and the Vercel AI SDK (ai.*).

type Event = { kind: 'trace' | 'observation'; data: Record<string, unknown> };
type Attrs = Record<string, unknown>;

// Attributes shown as input, output or trace details, so they are left out of metadata
const USED = [
    /^gen_ai\.(input|output)\.messages$/,
    /^gen_ai\.system_instructions$/,
    /^gen_ai\.(prompt|completion)(\.|$)/,
    /^llm\.(input|output)_messages\./,
    /^(input|output)\.(value|mime_type)$/,
    /^ai\.(prompt|response\.text)/,
    /^(tracelens|langfuse)\.(trace\.name|user\.id|session\.id|tags|trace\.tags)$/,
    /^(user|session)\.id$/,
    /^tag\.tags$/,
];

const first = (a: Attrs, keys: string[]) => keys.map((k) => a[k]).find((v) => v !== undefined && v !== '');

function text(a: Attrs, keys: string[]) {
    const v = first(a, keys);
    return v === undefined ? undefined : String(v);
}

function count(a: Attrs, keys: string[]) {
    for (const k of keys) {
        const n = Number(a[k]);
        if (a[k] !== undefined && a[k] !== '' && Number.isFinite(n) && n >= 0) return Math.round(n);
    }
    return undefined;
}

function parseJson(value: unknown) {
    if (typeof value !== 'string') return value;
    const trimmed = value.trim();
    if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return value;
    try {
        return JSON.parse(trimmed);
    } catch {
        return value;
    }
}

// Rebuilds flattened attributes such as "llm.input_messages.0.message.role" into a list
function unflatten(a: Attrs, prefix: string): unknown[] | undefined {
    let root: any;
    for (const [key, value] of Object.entries(a)) {
        if (!key.startsWith(prefix)) continue;
        const path = key.slice(prefix.length).split('.');
        if (!/^\d+$/.test(path[0]) || Number(path[0]) > 10_000) continue;
        root ??= [];
        let node = root;
        for (let i = 0; i < path.length; i++) {
            const part = path[i];
            if (part === '__proto__' || part === 'constructor' || part === 'prototype') break;
            const index = /^\d+$/.test(part) && Number(part) <= 10_000 ? Number(part) : part;
            if (i === path.length - 1) {
                node[index] = parseJson(value);
            } else {
                if (typeof node[index] !== 'object' || node[index] === null) {
                    node[index] = /^\d+$/.test(path[i + 1]) ? [] : {};
                }
                node = node[index];
            }
        }
    }
    // OpenInference wraps each one as { message: {...} }
    return root?.filter((m: unknown) => m !== undefined).map((m: any) => m?.message ?? m);
}

function eventMessages(span: OtelSpan, side: 'input' | 'output') {
    const found: unknown[] = [];
    for (const e of span.events) {
        if (side === 'input' && e.name === 'gen_ai.content.prompt') return parseJson(e.attributes['gen_ai.prompt']);
        if (side === 'output' && e.name === 'gen_ai.content.completion') return parseJson(e.attributes['gen_ai.completion']);
        const isInput = /^gen_ai\.(system|user|assistant|tool)\.message$/.test(e.name);
        if (side === 'input' ? isInput : e.name === 'gen_ai.choice') {
            const role = e.name.split('.')[1];
            // A choice holds the answer in "message", often as a JSON string
            const answer = side === 'output' ? parseJson(e.attributes.message) : undefined;
            found.push(side === 'input' ? { role, ...e.attributes } : answer && typeof answer === 'object' ? answer : e.attributes);
        }
    }
    return found.length > 0 ? found : undefined;
}

function readInput(span: OtelSpan) {
    const a = span.attributes;
    let messages = parseJson(a['gen_ai.input.messages']);
    const instructions = parseJson(a['gen_ai.system_instructions']);
    if (Array.isArray(messages) && instructions !== undefined) {
        messages = [{ role: 'system', parts: instructions }, ...messages];
    }
    return (
        messages ??
        unflatten(a, 'gen_ai.prompt.') ??
        unflatten(a, 'llm.input_messages.') ??
        parseJson(a['gen_ai.prompt']) ??
        parseJson(a['input.value']) ??
        parseJson(a['ai.prompt.messages']) ??
        parseJson(a['ai.prompt']) ??
        eventMessages(span, 'input')
    );
}

function readOutput(span: OtelSpan) {
    const a = span.attributes;
    return (
        parseJson(a['gen_ai.output.messages']) ??
        unflatten(a, 'gen_ai.completion.') ??
        unflatten(a, 'llm.output_messages.') ??
        parseJson(a['gen_ai.completion']) ??
        parseJson(a['output.value']) ??
        a['ai.response.text'] ??
        eventMessages(span, 'output')
    );
}

// The text of one message, or undefined when it holds more than text (such as tool calls)
function messageText(m: any): string | undefined {
    if (typeof m === 'string') return m;
    if (!m || typeof m !== 'object') return undefined;
    if (m.tool_calls || m.toolCalls) return undefined;
    if (typeof m.content === 'string') return m.content;
    if (typeof m.message === 'object') return messageText(m.message);
    if (Array.isArray(m.parts) && m.parts.every((p: any) => p?.type === 'text')) {
        return m.parts.map((p: any) => p.content).join('');
    }
    return undefined;
}

// A single plain answer is shown as its text, as the SDK does
function simplifyOutput(output: unknown) {
    const list = Array.isArray(output) ? output : [output];
    if (list.length === 1) return messageText(list[0]) ?? output;
    return output;
}

// The last user message, which is what the trace list shows as the question
function lastUserText(input: unknown) {
    if (!Array.isArray(input)) return undefined;
    for (let i = input.length - 1; i >= 0; i--) {
        if (input[i]?.role === 'user') return messageText(input[i]);
    }
    return undefined;
}

function stepType(span: OtelSpan, model: string | undefined) {
    const a = span.attributes;
    const kind = String(a['openinference.span.kind'] ?? a['traceloop.span.kind'] ?? '').toUpperCase();
    const operation = String(a['gen_ai.operation.name'] ?? '');
    if (kind === 'TOOL' || operation === 'execute_tool') return 'tool';
    if (kind === 'RETRIEVER') return 'retrieval';
    if (kind === 'LLM' || kind === 'EMBEDDING' || model) return 'generation';
    return 'span';
}

const iso = (ns: bigint) => new Date(ns > 0n ? Number(ns / 1_000_000n) : Date.now()).toISOString();

function stringList(value: unknown) {
    const list = parseJson(value);
    if (Array.isArray(list)) return list.map(String);
    return typeof list === 'string' && list ? list.split(',').map((t) => t.trim()).filter(Boolean) : [];
}

export function spansToEvents(spans: OtelSpan[]): Event[] {
    const steps: Event[] = [];
    const traces: Array<{ span: OtelSpan; data: Record<string, unknown> }> = [];
    const tokensByTrace = new Map<string, number>();
    const detailsByTrace = new Map<string, Attrs>();

    for (const span of spans) {
        const a = span.attributes;
        const settings = parseJson(a['llm.invocation_parameters']) as { model?: unknown } | undefined;
        const model =
            text(a, ['gen_ai.response.model', 'gen_ai.request.model', 'llm.model_name', 'ai.model.id']) ??
            (typeof settings?.model === 'string' && settings.model ? settings.model : undefined);
        const type = stepType(span, model);
        const promptTokens = count(a, [
            'gen_ai.usage.input_tokens',
            'gen_ai.usage.prompt_tokens',
            'llm.token_count.prompt',
            'ai.usage.promptTokens',
        ]) ?? 0;
        const completionTokens = count(a, [
            'gen_ai.usage.output_tokens',
            'gen_ai.usage.completion_tokens',
            'llm.token_count.completion',
            'ai.usage.completionTokens',
        ]) ?? 0;
        const totalTokens =
            count(a, ['llm.usage.total_tokens', 'llm.token_count.total', 'gen_ai.usage.total_tokens']) ??
            promptTokens + completionTokens;

        const failed = span.status.code === 2;
        const exception = span.events.find((e) => e.name === 'exception')?.attributes;
        let output = simplifyOutput(readOutput(span));
        if (failed && (output === undefined || output === '')) {
            output = span.status.message || exception?.['exception.message'] || a['error.type'] || 'Error';
        }
        const input = readInput(span);

        const metadata: Attrs = {};
        for (const [key, value] of Object.entries(a)) {
            if (!USED.some((pattern) => pattern.test(key))) metadata[key] = value;
        }
        if (span.resource['service.name'] !== undefined) metadata['service.name'] = span.resource['service.name'];
        if (span.scope) metadata['otel.scope'] = span.scope;

        // Trace details may be set on any span of the trace
        const details = detailsByTrace.get(span.traceId) ?? {};
        for (const [field, keys] of Object.entries({
            name: ['tracelens.trace.name', 'langfuse.trace.name'],
            userId: ['tracelens.user.id', 'langfuse.user.id', 'user.id'],
            sessionId: ['tracelens.session.id', 'langfuse.session.id', 'session.id'],
            tags: ['tracelens.tags', 'langfuse.trace.tags', 'tag.tags'],
        })) {
            details[field] ??= first(a, keys);
        }
        detailsByTrace.set(span.traceId, details);

        const latencyMs = span.endNs > span.startNs ? Number(span.endNs - span.startNs) / 1e6 : 0;
        const isRoot = !span.parentSpanId;

        if (!isRoot || type !== 'span') {
            if (type === 'generation') tokensByTrace.set(span.traceId, (tokensByTrace.get(span.traceId) ?? 0) + totalTokens);
            steps.push({
                kind: 'observation',
                data: {
                    spanId: span.spanId,
                    traceId: span.traceId,
                    parentSpanId: span.parentSpanId,
                    type,
                    name: span.name,
                    model,
                    input,
                    output,
                    metadata,
                    promptTokens,
                    completionTokens,
                    totalTokens,
                    status: failed ? 'error' : 'ok',
                    startTime: iso(span.startNs),
                    endTime: iso(span.endNs || span.startNs),
                    latencyMs,
                },
            });
        }

        if (isRoot) {
            traces.push({
                span,
                data: {
                    traceId: span.traceId,
                    name: span.name,
                    input: type === 'generation' ? lastUserText(input) ?? input : input,
                    output,
                    metadata,
                    status: failed ? 'error' : 'ok',
                    latencyMs,
                    timestamp: iso(span.startNs),
                },
            });
        }
    }

    // Steps of the trace that came in the same export count towards its tokens
    const roots: Event[] = traces.map(({ span, data }) => {
        const details = detailsByTrace.get(span.traceId) ?? {};
        return {
            kind: 'trace',
            data: {
                ...data,
                name: details.name !== undefined ? String(details.name) : data.name,
                userId: details.userId !== undefined ? String(details.userId) : undefined,
                sessionId: details.sessionId !== undefined ? String(details.sessionId) : undefined,
                tags: stringList(details.tags),
                totalTokens: tokensByTrace.get(span.traceId) ?? 0,
            },
        };
    });

    return [...steps, ...roots];
}
