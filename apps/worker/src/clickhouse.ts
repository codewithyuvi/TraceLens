import { createClient } from '@clickhouse/client';

export const clickhouse = createClient({
    url: process.env.CLICKHOUSE_URL || 'http://localhost:8124',
    database: process.env.CLICKHOUSE_DATABASE || 'llm_obs',
    username: process.env.CLICKHOUSE_USER || 'default',
    password: process.env.CLICKHOUSE_PASSWORD || 'clickhouse',
});

export interface TraceRow {
    trace_id: string;
    project_id: string;
    name: string;
    user_id: string | null;
    session_id: string | null;
    input: string;
    output: string;
    metadata: string;
    tags: string[];
    status: string;
    total_tokens: number;
    latency_ms: number;
    timestamp: string;
}

export interface ObservationRow {
    span_id: string;
    trace_id: string;
    project_id: string;
    parent_span_id: string | null;
    type: string;
    name: string;
    model: string | null;
    input: string;
    output: string;
    metadata: string;
    prompt_tokens: number;
    completion_tokens: number;
    total_tokens: number;
    status: string;
    start_time: string;
    end_time: string;
    latency_ms: number;
}

// Batch insert traces into ClickHouse
export async function insertTraces(rows: TraceRow[]) {
    if (rows.length === 0) return;
    await clickhouse.insert({
        table: 'traces',
        values: rows,
        format: 'JSONEachRow',
    });
}

// Batch insert observations into ClickHouse
export async function insertObservations(rows: ObservationRow[]) {
    if (rows.length === 0) return;
    await clickhouse.insert({
        table: 'observations',
        values: rows,
        format: 'JSONEachRow',
    });
}