import { createClient } from '@clickhouse/client';

export const clickhouse = createClient({
    url: process.env.CLICKHOUSE_URL || 'http://localhost:8124',
    database: process.env.CLICKHOUSE_DATABASE || 'llm_obs',
    username: process.env.CLICKHOUSE_USER || 'default',
    password: process.env.CLICKHOUSE_PASSWORD || 'clickhouse',
});

export interface TraceRecord {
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

export interface ObservationRecord {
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

// Fetch recent traces of the given projects, with optional search filter
export async function getTraces(projectIds: string[], search?: string): Promise<TraceRecord[]> {
    if (projectIds.length === 0) return [];
    const hasSearch = Boolean(search && search.trim().length > 0);
    const query = hasSearch
        ? `SELECT * FROM traces
       WHERE project_id IN {projects:Array(String)}
         AND (name ILIKE {q:String} OR input ILIKE {q:String} OR output ILIKE {q:String})
       ORDER BY timestamp DESC LIMIT 50`
        : `SELECT * FROM traces
       WHERE project_id IN {projects:Array(String)}
       ORDER BY timestamp DESC LIMIT 50`;

    const result = await clickhouse.query({
        query,
        query_params: {
            projects: projectIds,
            ...(hasSearch ? { q: `%${search!.trim()}%` } : {}),
        },
        format: 'JSONEachRow',
    });

    return result.json<TraceRecord>();
}

// Fetch a single trace and all its observations (spans/generations)
export async function getTraceById(projectIds: string[], traceId: string) {
    if (projectIds.length === 0) return { trace: null, observations: [] };
    const traceRes = await clickhouse.query({
        query: `SELECT * FROM traces
       WHERE project_id IN {projects:Array(String)} AND trace_id = {id:String} LIMIT 1`,
        query_params: { projects: projectIds, id: traceId },
        format: 'JSONEachRow',
    });
    const traces = await traceRes.json<TraceRecord>();
    const trace = traces[0] ?? null;

    if (!trace) return { trace: null, observations: [] };

    const obsRes = await clickhouse.query({
        query: `SELECT * FROM observations
       WHERE project_id = {project:String} AND trace_id = {id:String} ORDER BY start_time ASC`,
        query_params: { project: trace.project_id, id: traceId },
        format: 'JSONEachRow',
    });
    const observations = await obsRes.json<ObservationRecord>();

    return { trace, observations };
}