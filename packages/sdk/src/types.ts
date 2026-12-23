// 1. to start the sdk
export interface SDKConfig {
  apiKey: string;
  endpoint: string;         // e.g. "http://localhost:4000"
  flushIntervalMs?: number; // kitni der me data bhejna hai (default 2000ms)
  batchSize?: number;       // ek saath kitne events bhejne hain (default 20)
  maxQueueSize?: number;    // events kept while the server cannot be reached (default 10000)
}

// 2. Record of AI Request
export interface TracePayload {
  traceId: string;
  name: string;
  userId?: string;
  sessionId?: string;
  input: unknown;
  output?: unknown;
  metadata?: Record<string, unknown>;
  tags?: string[];
  status: 'ok' | 'error';
  totalTokens: number;
  latencyMs: number;
  timestamp: string; // ISO date string
}

// 3. Request ke andar ke steps: LLM call, RAG retrieval, ya Tool call
// (ClickHouse `observations` table se match karta hai)
export interface ObservationPayload {
  spanId: string;
  traceId: string;
  parentSpanId?: string;
  type: 'span' | 'generation' | 'tool' | 'retrieval';
  name: string;
  model?: string;
  input?: unknown;
  output?: unknown;
  metadata?: Record<string, unknown>;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  status: 'ok' | 'error';
  startTime: string;
  endTime: string;
  latencyMs: number;
}

// The live version of a prompt saved in the dashboard
export interface Prompt {
  name: string;
  version: number;
  template: string;
  model: string;
}

// 4. Queue me rakhne ke liye wrapper
export type QueuedEvent =
  | { kind: 'trace'; data: TracePayload }
  | { kind: 'observation'; data: ObservationPayload };