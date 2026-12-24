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

// Sending traces
const SEND_TIMEOUT_MS = 15_000;
const MAX_EVENTS_PER_REQUEST = 500; // The server accepts up to 1000
const FIRST_RETRY_MS = 1_000;
const LONGEST_RETRY_MS = 60_000;
const SHUTDOWN_TIMEOUT_MS = 10_000;

export class ObservabilityClient {
    private apiKey: string;
    private endpoint: string;
    private batchSize: number;
    private queue: QueuedEvent[] = [];
    private maxQueueSize: number;
    private timer: NodeJS.Timeout;
    private sending: Promise<void> | null = null;
    private inFlight = 0; // Events in the request being sent
    private sendSize = MAX_EVENTS_PER_REQUEST;
    private failures = 0;
    private retryAt = 0;
    private dropped = 0;
    private stopped = false;
    private prompts = new Map<string, { prompt: Prompt; freshUntil: number }>();

    constructor(config: SDKConfig) {
        this.apiKey = config.apiKey;
        this.endpoint = config.endpoint.replace(/\/+$/, ''); // Remove trailing slash
        this.batchSize = config.batchSize ?? 20;
        this.maxQueueSize = config.maxQueueSize ?? 10_000;

        const interval = config.flushIntervalMs ?? 2000;
        this.timer = setInterval(() => {
            void this.flush();
        }, interval);

        // Prevent timer from keeping the Node.js process alive on exit
        this.timer.unref();

        // Send what is left when a Node.js app ends on its own. Not on Ctrl+C or a
        // crash: call shutdown() for those, and in serverless functions.
        process.once?.('beforeExit', () => {
            if (this.queue.length > 0 && !this.stopped) void this.shutdown();
        });
    }

    // Push an event to the queue and flush if batchSize is reached
    private enqueue(event: QueuedEvent) {
        if (this.stopped) return;
        this.queue.push(event);

        // While the server cannot be reached, keep only the newest events
        if (this.queue.length > this.maxQueueSize) {
            const extra = this.queue.length - this.maxQueueSize;
            this.queue.splice(0, extra);
            if (this.dropped === 0) {
                console.error(`[tracelens] Over ${this.maxQueueSize} events are waiting to be sent; dropping the oldest`);
            }
            this.dropped += extra;
        }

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
            if (!cached) throw new Error(`[tracelens] Could not get prompt "${name}"`, { cause: err });

            // Keep the host AI app working with the last known version, and ask again in a minute
            console.error(`[tracelens] Could not refresh prompt "${name}", using v${cached.prompt.version}:`, err);
            cached.freshUntil = Date.now() + PROMPT_CACHE_MS;
            return cached.prompt;
        }
    }

    // Send the waiting events to the Ingest API. Events the server could not take
    // stay in the queue and are tried again later, waiting longer after each failure.
    flush(): Promise<void> {
        if (this.queue.length === 0 || Date.now() < this.retryAt) return Promise.resolve();
        this.sending ??= this.sendAll().finally(() => {
            this.sending = null;
        });
        return this.sending;
    }

    private async sendAll() {
        while (this.queue.length > 0 && Date.now() >= this.retryAt) {
            const batch = this.queue.splice(0, this.sendSize);
            this.inFlight = batch.length;
            const result = await this.send(batch).finally(() => {
                this.inFlight = 0;
            });

            if (result === 'sent') {
                if (this.failures > 0 || this.dropped > 0) {
                    const lost = this.dropped > 0 ? `; ${this.dropped} older events were dropped while waiting` : '';
                    console.error(`[tracelens] Sending traces works again${lost}`);
                }
                this.failures = 0;
                this.dropped = 0;
                this.sendSize = Math.min(MAX_EVENTS_PER_REQUEST, this.sendSize * 2);
            } else if (result === 'too-large' && batch.length > 1) {
                // Send it again in smaller parts
                this.queue.unshift(...batch);
                this.sendSize = Math.ceil(batch.length / 2);
            } else if (result === 'too-large' || result === 'rejected') {
                // Sending again would fail the same way
            } else {
                this.queue.unshift(...batch);
                this.failures++;
                const backoff = Math.min(LONGEST_RETRY_MS, FIRST_RETRY_MS * 2 ** (this.failures - 1));
                // Some randomness, so many apps do not all retry at the same moment
                const wait = Math.max(result.retryAfterMs ?? 0, backoff * (0.5 + Math.random() / 2));
                this.retryAt = Date.now() + wait;
                if (this.failures === 1) {
                    console.error(`[tracelens] Could not send traces (${result.reason}); trying again`);
                }
            }
        }
    }

    private async send(
        batch: QueuedEvent[]
    ): Promise<'sent' | 'too-large' | 'rejected' | { reason: string; retryAfterMs?: number }> {
        let res: Response;
        try {
            res = await fetch(`${this.endpoint}/v1/traces`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'x-api-key': this.apiKey,
                },
                body: JSON.stringify({ events: batch }),
                signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
            });
        } catch (err) {
            // Never crash the host AI app on network errors
            return { reason: err instanceof Error && err.name === 'TimeoutError' ? 'no answer' : 'server not reachable' };
        }

        if (res.ok) return 'sent';
        if (res.status === 413) return 'too-large';
        if (res.status === 429 || res.status === 408 || res.status >= 500) {
            const seconds = Number(res.headers.get('retry-after'));
            return {
                reason: res.status === 429 ? 'server busy' : `HTTP ${res.status}`,
                retryAfterMs: seconds > 0 ? seconds * 1000 : undefined,
            };
        }
        // Such as a wrong API key, or an event the server found invalid. Its answer says why.
        const reason = await serverReason(res);
        console.error(`[tracelens] Server rejected ${batch.length} events (HTTP ${res.status})${reason ? `: ${reason}` : ''}`);
        return 'rejected';
    }

    // Stop recording and send what is left, trying for up to timeoutMs
    async shutdown(timeoutMs = SHUTDOWN_TIMEOUT_MS) {
        this.stopped = true;
        clearInterval(this.timer);
        const deadline = Date.now() + timeoutMs;

        const until = (time: number) => new Promise((resolve) => setTimeout(resolve, Math.max(0, time - Date.now())));

        while (this.queue.length > 0 && Date.now() < deadline) {
            await until(Math.min(this.retryAt, deadline));
            // Do not wait past the deadline for a slow server
            await Promise.race([this.flush(), until(deadline)]);
        }
        const unsent = this.queue.length + this.inFlight;
        if (unsent > 0) {
            console.error(`[tracelens] ${unsent} events were not sent before shutdown`);
        }
    }
}

// The "error" message in the server's JSON answer, if it sent one
async function serverReason(res: Response): Promise<string> {
    try {
        const body = (await res.json()) as { error?: unknown };
        return typeof body?.error === 'string' ? body.error.slice(0, 500) : '';
    } catch {
        return '';
    }
}

export function init(config: SDKConfig) {
    return new ObservabilityClient(config);
}