import crypto from 'node:crypto';
import type {
    SDKConfig,
    TracePayload,
    ObservationPayload,
    QueuedEvent,
    Prompt,
} from './types';

const PROMPT_CACHE_MS = 60_000;
const PROMPT_TIMEOUT_MS = 5_000;

export class ObservabilityClient {
    private apiKey: string;
    private endpoint: string;
    private batchSize: number;
    private queue: QueuedEvent[] = [];
    private timer: NodeJS.Timeout;
    private prompts = new Map<string, { prompt: Prompt; freshUntil: number }>();

    constructor(config: SDKConfig) {
        this.apiKey = config.apiKey;
        this.endpoint = config.endpoint.replace(/\/+$/, ''); // Remove trailing slash
        this.batchSize = config.batchSize ?? 20;

        const interval = config.flushIntervalMs ?? 2000;
        this.timer = setInterval(() => {
            void this.flush();
        }, interval);

        // Prevent timer from keeping the Node.js process alive on exit
        this.timer.unref();
    }

    // Push an event to the queue and flush if batchSize is reached
    private enqueue(event: QueuedEvent) {
        this.queue.push(event);
        if (this.queue.length >= this.batchSize) {
            void this.flush();
        }
    }

    // Start a new trace
    trace(opts: {
        name: string;
        userId?: string;
        sessionId?: string;
        input: unknown;
        metadata?: Record<string, unknown>;
        tags?: string[];
    }) {
        const traceId = crypto.randomUUID();
        const traceStart = Date.now();
        let totalTokens = 0;

        const startObservation = (
            type: ObservationPayload['type'],
            spanOpts: {
                name: string;
                model?: string;
                input?: unknown;
                metadata?: Record<string, unknown>;
                parentSpanId?: string;
            }
        ) => {
            const spanId = crypto.randomUUID();
            const spanStart = Date.now();

            return {
                spanId,
                end: (endOpts?: {
                    output?: unknown;
                    status?: 'ok' | 'error';
                    usage?: {
                        promptTokens?: number;
                        completionTokens?: number;
                        totalTokens?: number;
                    };
                }) => {
                    const spanEnd = Date.now();
                    const promptTokens = endOpts?.usage?.promptTokens ?? 0;
                    const completionTokens = endOpts?.usage?.completionTokens ?? 0;
                    const tokens =
                        endOpts?.usage?.totalTokens ?? promptTokens + completionTokens;

                    totalTokens += tokens;

                    this.enqueue({
                        kind: 'observation',
                        data: {
                            spanId,
                            traceId,
                            parentSpanId: spanOpts.parentSpanId,
                            type,
                            name: spanOpts.name,
                            model: spanOpts.model,
                            input: spanOpts.input,
                            output: endOpts?.output,
                            metadata: spanOpts.metadata,
                            promptTokens,
                            completionTokens,
                            totalTokens: tokens,
                            status: endOpts?.status ?? 'ok',
                            startTime: new Date(spanStart).toISOString(),
                            endTime: new Date(spanEnd).toISOString(),
                            latencyMs: spanEnd - spanStart,
                        },
                    });
                },
            };
        };

        return {
            traceId,
            span: (spanOpts: {
                name: string;
                type?: 'span' | 'tool' | 'retrieval';
                input?: unknown;
                metadata?: Record<string, unknown>;
                parentSpanId?: string;
            }) => startObservation(spanOpts.type ?? 'span', spanOpts),

            generation: (genOpts: {
                name: string;
                model: string;
                input?: unknown;
                metadata?: Record<string, unknown>;
                parentSpanId?: string;
            }) => startObservation('generation', genOpts),

            end: (endOpts?: { output?: unknown; status?: 'ok' | 'error' }) => {
                const payload: TracePayload = {
                    traceId,
                    name: opts.name,
                    userId: opts.userId,
                    sessionId: opts.sessionId,
                    input: opts.input,
                    output: endOpts?.output,
                    metadata: opts.metadata,
                    tags: opts.tags,
                    status: endOpts?.status ?? 'ok',
                    totalTokens,
                    latencyMs: Date.now() - traceStart,
                    timestamp: new Date(traceStart).toISOString(),
                };
                this.enqueue({ kind: 'trace', data: payload });
            },
        };
    }

    // Get the live version of a prompt saved in the dashboard.
    // Kept for a minute, so a newly chosen live version can take that long to arrive.
    async getPrompt(name: string): Promise<Prompt> {
        const cached = this.prompts.get(name);
        if (cached && Date.now() < cached.freshUntil) return cached.prompt;

        try {
            const res = await fetch(`${this.endpoint}/v1/prompts/${encodeURIComponent(name)}`, {
                headers: { 'x-api-key': this.apiKey },
                signal: AbortSignal.timeout(PROMPT_TIMEOUT_MS),
            });
            const body = (await res.json().catch(() => null)) as { prompt?: Prompt; error?: string } | null;
            if (!res.ok || !body?.prompt) throw new Error(body?.error ?? `HTTP ${res.status}`);

            this.prompts.set(name, { prompt: body.prompt, freshUntil: Date.now() + PROMPT_CACHE_MS });
            return body.prompt;
        } catch (err) {
            if (!cached) throw new Error(`[llm-obs-sdk] Could not get prompt "${name}"`, { cause: err });

            // Keep the host AI app working with the last known version, and ask again in a minute
            console.error(`[llm-obs-sdk] Could not refresh prompt "${name}", using v${cached.prompt.version}:`, err);
            cached.freshUntil = Date.now() + PROMPT_CACHE_MS;
            return cached.prompt;
        }
    }

    // Flush all queued events to the Ingest API
    async flush() {
        if (this.queue.length === 0) return;

        const batch = this.queue.splice(0, this.queue.length);
        try {
            const res = await fetch(`${this.endpoint}/v1/traces`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'x-api-key': this.apiKey,
                },
                body: JSON.stringify({ events: batch }),
            });
            if (!res.ok) {
                console.error(`[llm-obs-sdk] Server rejected ${batch.length} events (HTTP ${res.status})`);
            }
        } catch (err) {
            // Never crash the host AI app on network errors
            console.error('[llm-obs-sdk] Flush failed:', err);
        }
    }

    async shutdown() {
        clearInterval(this.timer);
        await this.flush();
    }
}

export function init(config: SDKConfig) {
    return new ObservabilityClient(config);
}