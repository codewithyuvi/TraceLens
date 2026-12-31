import { ClickHouseError } from '@clickhouse/client';
import type { ObservationRow, TraceRow } from './clickhouse';

// A Kafka message as the worker reads it
export interface IncomingMessage {
    key: Buffer | null;
    value: Buffer | null;
    offset: string;
    timestamp: string;
    headers?: Record<string, Buffer | string | (Buffer | string)[] | undefined>;
}

// The ingest API puts the id of the request each event came in with in this header
export const REQUEST_ID_HEADER = 'tracelens-request-id';

export function requestIdOf(message: IncomingMessage) {
    const value = message.headers?.[REQUEST_ID_HEADER];
    return (Array.isArray(value) ? value[0] : value)?.toString() || undefined;
}

// The requests a set of messages came from, each once
export const requestIdsOf = (messages: IncomingMessage[]) => [
    ...new Set(messages.map(requestIdOf).filter((id): id is string => !!id)),
];

// An event the worker could not read or save, kept so it can be replayed once the cause is fixed
export interface DeadLetter {
    message: IncomingMessage;
    stage: 'read' | 'save';
    error: string;
}

export interface BatchDeps {
    insertTraces: (rows: TraceRow[]) => Promise<void>;
    insertObservations: (rows: ObservationRow[]) => Promise<void>;
    deadLetter: (letters: DeadLetter[]) => Promise<void>;
    // Waits between tries; tests pass one that does not wait
    sleep?: (ms: number) => Promise<void>;
}

const TRIES = 3;
const realSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

// Convert ISO timestamp to ClickHouse DateTime64(3) format. Without one, the time Kafka
// received the event is used: it stays the same when the event is delivered again, so the
// copy is still recognised as one.
function toCHTime(iso: unknown, received: Date): string {
    const d = iso ? new Date(String(iso)) : received;
    if (Number.isNaN(d.getTime())) throw new Error(`Not a date: ${String(iso).slice(0, 40)}`);
    return d.toISOString().replace('T', ' ').replace('Z', '');
}

function safeJson(val: unknown): string {
    if (val === undefined || val === null) return '';
    return typeof val === 'string' ? val : JSON.stringify(val);
}

type Row = { table: 'traces'; row: TraceRow } | { table: 'observations'; row: ObservationRow };

// Turns one Kafka message into a ClickHouse row. Throws when the message cannot be read.
export function toRow(message: IncomingMessage): Row {
    if (!message.value) throw new Error('Empty message');
    const parsed = JSON.parse(message.value.toString()) as {
        projectId?: unknown;
        kind?: unknown;
        data?: Record<string, any>;
    };
    const { projectId, kind, data } = parsed ?? {};
    if (typeof projectId !== 'string' || !projectId) throw new Error('Missing projectId');
    if (!data || typeof data !== 'object') throw new Error('Missing data');
    const received = new Date(Number(message.timestamp));

    if (kind === 'trace') {
        return {
            table: 'traces',
            row: {
                trace_id: String(data.traceId),
                project_id: projectId,
                name: String(data.name || 'unnamed'),
                user_id: data.userId ? String(data.userId) : null,
                session_id: data.sessionId ? String(data.sessionId) : null,
                input: safeJson(data.input),
                output: safeJson(data.output),
                metadata: safeJson(data.metadata || {}),
                tags: Array.isArray(data.tags) ? data.tags.map(String) : [],
                status: String(data.status || 'ok'),
                total_tokens: Number(data.totalTokens || 0),
                latency_ms: Number(data.latencyMs || 0),
                timestamp: toCHTime(data.timestamp, received),
            },
        };
    }
    if (kind === 'observation') {
        return {
            table: 'observations',
            row: {
                span_id: String(data.spanId),
                trace_id: String(data.traceId),
                project_id: projectId,
                parent_span_id: data.parentSpanId ? String(data.parentSpanId) : null,
                type: String(data.type || 'span'),
                name: String(data.name || 'unnamed'),
                model: data.model ? String(data.model) : null,
                input: safeJson(data.input),
                output: safeJson(data.output),
                metadata: safeJson(data.metadata || {}),
                prompt_tokens: Number(data.promptTokens || 0),
                completion_tokens: Number(data.completionTokens || 0),
                total_tokens: Number(data.totalTokens || 0),
                status: String(data.status || 'ok'),
                start_time: toCHTime(data.startTime, received),
                end_time: toCHTime(data.endTime, received),
                latency_ms: Number(data.latencyMs || 0),
            },
        };
    }
    throw new Error(`Unknown kind: ${String(kind).slice(0, 40)}`);
}

// ClickHouse refused the data itself, so trying again cannot help. Anything else (the server
// is down, busy or out of memory) may pass on a later try.
export function isBadData(err: unknown) {
    return (
        err instanceof ClickHouseError &&
        /^(CANNOT_(PARSE|READ|CONVERT|INSERT)|TYPE_MISMATCH|INCORRECT_DATA|ARGUMENT_OUT_OF_BOUND|VALUE_IS_OUT_OF_RANGE|TOO_LARGE_STRING_SIZE)/.test(
            err.type ?? ''
        )
    );
}

const describe = (err: unknown) => (err instanceof Error ? err.message : String(err)).split('\n')[0].slice(0, 500);

// Tries one insert up to TRIES times. Returns the error that stopped it, or null once saved.
// Data ClickHouse refuses is not tried again: it would fail the same way.
async function tryInsert<T>(rows: T[], insert: (rows: T[]) => Promise<void>, sleep: (ms: number) => Promise<void>) {
    for (let attempt = 1; ; attempt++) {
        try {
            await insert(rows);
            return null;
        } catch (err) {
            if (isBadData(err) || attempt >= TRIES) return err;
            await sleep(1000 * 2 ** (attempt - 1));
        }
    }
}

// Saves rows and returns the ones that could not be saved. When ClickHouse refuses the data,
// the rows are split in half until the bad ones are found, so the good rows are still saved.
// When ClickHouse cannot be reached after a few tries, all the rows are returned.
async function save<T>(
    rows: { row: T; message: IncomingMessage }[],
    insert: (rows: T[]) => Promise<void>,
    sleep: (ms: number) => Promise<void>
): Promise<DeadLetter[]> {
    if (rows.length === 0) return [];
    const err = await tryInsert(
        rows.map((r) => r.row),
        insert,
        sleep
    );
    if (!err) return [];
    if (isBadData(err) && rows.length > 1) {
        const half = Math.ceil(rows.length / 2);
        return [...(await save(rows.slice(0, half), insert, sleep)), ...(await save(rows.slice(half), insert, sleep))];
    }
    return rows.map((r) => ({ message: r.message, stage: 'save' as const, error: describe(err) }));
}

// Saves one batch of Kafka messages. Events that cannot be read or saved go to the dead-letter
// topic and the rest of the batch is saved, so the queue keeps moving. Throws only when the
// dead-letter topic cannot be reached either; Kafka then delivers the batch again, and rows
// saved twice are dropped as duplicates.
export async function processBatch(messages: IncomingMessage[], deps: BatchDeps) {
    const sleep = deps.sleep ?? realSleep;
    const traces: { row: TraceRow; message: IncomingMessage }[] = [];
    const observations: { row: ObservationRow; message: IncomingMessage }[] = [];
    const unread: DeadLetter[] = [];

    for (const message of messages) {
        try {
            const r = toRow(message);
            if (r.table === 'traces') traces.push({ row: r.row, message });
            else observations.push({ row: r.row, message });
        } catch (err) {
            unread.push({ message, stage: 'read', error: describe(err) });
        }
    }

    const unsavedTraces = await save(traces, deps.insertTraces, sleep);
    const unsavedObservations = await save(observations, deps.insertObservations, sleep);
    const dead = [...unread, ...unsavedTraces, ...unsavedObservations];
    if (dead.length > 0) await deps.deadLetter(dead);

    return {
        traces: traces.length - unsavedTraces.length,
        observations: observations.length - unsavedObservations.length,
        dead: dead.length,
    };
}
