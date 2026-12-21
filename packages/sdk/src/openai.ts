import type { ObservabilityClient } from './client';

type Trace = ReturnType<ObservabilityClient['trace']>;
type Generation = ReturnType<Trace['generation']>;

export interface ObserveOptions {
    // Add each call as a step of this trace, instead of making a trace for each call
    parent?: Trace;
    // Used for the traces made for each call
    traceName?: string;
    userId?: string;
    sessionId?: string;
    tags?: string[];
    metadata?: Record<string, unknown>;
    // The name of each step (default "chat")
    generationName?: string;
}

// The parts of the OpenAI library this file reads. Kept loose, so it works with
// any version of the library and with OpenAI-style APIs such as Gemini's.
interface Message {
    role?: string;
    content?: unknown;
    [key: string]: unknown;
}
interface Usage {
    prompt_tokens?: number;
    completion_tokens?: number;
    total_tokens?: number;
}
interface Completion {
    choices?: { message?: Message }[];
    usage?: Usage | null;
}
interface ToolCallDelta {
    index?: number;
    id?: string;
    type?: string;
    function?: { name?: string; arguments?: string };
}
interface Chunk {
    choices?: { index?: number; delta?: { role?: string; content?: string | null; tool_calls?: ToolCallDelta[] } }[];
    usage?: Usage | null;
}
type ToolCall = { id?: string; type?: string; function: { name: string; arguments: string } };
type Params = { model?: string; messages?: Message[]; stream?: boolean; [key: string]: unknown };

/**
 * Records every chat call made through an OpenAI client, with its input, output,
 * model, tokens, time and errors. Returns a client to use in place of the original.
 *
 *   const openai = observeOpenAI(new OpenAI(), tracelens);
 *
 * Streams are recorded when you loop over them. Pass
 * stream_options: { include_usage: true } to get their token counts.
 */
export function observeOpenAI<T extends object>(
    client: T,
    tracelens: ObservabilityClient,
    options: ObserveOptions = {}
): T {
    return wrap(client, (path, value, owner) =>
        path === 'chat.completions.create' && typeof value === 'function'
            ? observeCreate(value as (...args: unknown[]) => unknown, owner, tracelens, options)
            : undefined
    );
}

// A proxy that passes everything through, except the values replace() swaps
function wrap<T extends object>(
    target: T,
    replace: (path: string, value: unknown, owner: object) => unknown,
    path = ''
): T {
    return new Proxy(target, {
        get(obj, key) {
            const value = Reflect.get(obj, key);
            if (typeof key !== 'string') return value;
            const at = path ? `${path}.${key}` : key;
            const swapped = replace(at, value, obj);
            if (swapped !== undefined) return swapped;
            if (typeof value === 'function') return value.bind(obj); // Keeps private fields working
            if ((at === 'chat' || at === 'chat.completions') && value && typeof value === 'object') {
                return wrap(value, replace, at);
            }
            return value;
        },
    });
}

function observeCreate(
    create: (...args: unknown[]) => unknown,
    completions: object,
    tracelens: ObservabilityClient,
    options: ObserveOptions
) {
    return (params: Params, ...rest: unknown[]) => {
        let call: Call | null = null;
        try {
            call = new Call(params, tracelens, options);
        } catch {
            // Recording must never break the app's own call
        }

        let result: unknown;
        try {
            result = create.call(completions, params, ...rest);
        } catch (err) {
            call?.failed(err);
            throw err;
        }

        // Watch the result without replacing it, so the library's own methods
        // on it (such as withResponse) keep working
        if (call && result && typeof (result as Promise<unknown>).then === 'function') {
            (result as Promise<unknown>).then(
                (value) => (params?.stream ? call.watchStream(value) : call.finished(value as Completion)),
                (err) => call.failed(err)
            );
        }
        return result;
    };
}

// One chat call being recorded
class Call {
    private trace: Trace;
    private ownTrace: boolean;
    private step: Generation;
    private done = false;

    constructor(params: Params, tracelens: ObservabilityClient, options: ObserveOptions) {
        const { messages, model, ...settings } = params ?? {};
        this.ownTrace = !options.parent;
        this.trace =
            options.parent ??
            tracelens.trace({
                name: options.traceName ?? 'openai-chat',
                input: lastUserMessage(messages),
                userId: options.userId,
                sessionId: options.sessionId,
                tags: options.tags,
                metadata: options.metadata,
            });
        this.step = this.trace.generation({
            name: options.generationName ?? 'chat',
            model: String(model ?? 'unknown'),
            input: messages,
            metadata: Object.keys(settings).length > 0 ? settings : undefined,
        });
    }

    finished(completion: Completion) {
        safely(() => {
            const messages = (completion?.choices ?? []).map((c) => c.message);
            this.end(messages.length === 1 ? simplify(messages[0]) : messages, completion?.usage);
        });
    }

    failed(err: unknown) {
        safely(() => {
            const message = err instanceof Error ? err.message : String(err);
            this.end(message, null, 'error');
        });
    }

    // Collect the answer while the app loops over the stream
    watchStream(stream: unknown) {
        safely(() => {
            const original = (stream as AsyncIterable<Chunk>)[Symbol.asyncIterator];
            if (typeof original !== 'function') return;
            const call = this;
            Object.defineProperty(stream, Symbol.asyncIterator, {
                configurable: true,
                value: async function* () {
                    const answer = new StreamedAnswer();
                    let error: unknown;
                    try {
                        for await (const chunk of { [Symbol.asyncIterator]: () => original.call(stream) }) {
                            safely(() => answer.add(chunk));
                            yield chunk;
                        }
                    } catch (err) {
                        error = err;
                        throw err;
                    } finally {
                        // Also runs when the app stops the loop early
                        if (error) call.failed(error);
                        else safely(() => call.end(answer.output(), answer.usage));
                    }
                },
            });
        });
    }

    private end(output: unknown, usage?: Usage | null, status: 'ok' | 'error' = 'ok') {
        if (this.done) return;
        this.done = true;
        this.step.end({
            output,
            status,
            usage: usage
                ? {
                      promptTokens: usage.prompt_tokens,
                      completionTokens: usage.completion_tokens,
                      totalTokens: usage.total_tokens,
                  }
                : undefined,
        });
        if (this.ownTrace) {
            const text = typeof output === 'object' && output && 'content' in output ? output.content : output;
            this.trace.end({ output: text, status });
        }
    }
}

// Joins the pieces of a streamed answer
class StreamedAnswer {
    private texts: string[] = [];
    private toolCalls: ToolCall[][] = [];
    usage: Usage | null = null;

    add(chunk: Chunk) {
        if (chunk?.usage) this.usage = chunk.usage;
        for (const choice of chunk?.choices ?? []) {
            const i = choice.index ?? 0;
            const delta = choice.delta ?? {};
            if (delta.content) this.texts[i] = (this.texts[i] ?? '') + delta.content;
            for (const part of delta.tool_calls ?? []) {
                const calls = (this.toolCalls[i] ??= []);
                const call = (calls[part.index ?? 0] ??= { function: { name: '', arguments: '' } });
                if (part.id) call.id = part.id;
                if (part.type) call.type = part.type;
                call.function.name += part.function?.name ?? '';
                call.function.arguments += part.function?.arguments ?? '';
            }
        }
    }

    output() {
        const count = Math.max(this.texts.length, this.toolCalls.length, 1);
        const answers = Array.from({ length: count }, (_, i) =>
            simplify({
                role: 'assistant',
                content: this.texts[i] ?? null,
                ...(this.toolCalls[i] ? { tool_calls: this.toolCalls[i].filter(Boolean) } : {}),
            })
        );
        return count === 1 ? answers[0] : answers;
    }
}

// Plain text when the answer is only text, the whole message when it calls tools
function simplify(message?: Message) {
    if (!message) return null;
    return typeof message.content === 'string' && !message.tool_calls ? message.content : message;
}

// The question, for the trace list. The step keeps every message.
function lastUserMessage(messages?: Message[]) {
    const last = [...(messages ?? [])].reverse().find((m) => m?.role === 'user');
    if (!last) return messages;
    if (Array.isArray(last.content)) {
        const text = last.content
            .map((part: { type?: string; text?: string }) => (part?.type === 'text' ? part.text : ''))
            .join('');
        return text || last.content;
    }
    return last.content;
}

function safely(work: () => void) {
    try {
        work();
    } catch (err) {
        console.error('[llm-obs-sdk] Could not record an OpenAI call:', err);
    }
}
