import { createClient } from '@clickhouse/client';

export const clickhouse = createClient({
    url: process.env.CLICKHOUSE_URL || 'http://localhost:8124',
    database: process.env.CLICKHOUSE_DATABASE || 'llm_obs',
    username: process.env.CLICKHOUSE_USER || 'default',
    password: process.env.CLICKHOUSE_PASSWORD,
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

export interface TraceFilters {
    search?: string;
    status?: 'ok' | 'error';
    hours?: number; // Only traces from the last so many hours
    user?: string;
    session?: string;
    tag?: string;
    before?: string; // `next` of the previous page
}

const PAGE_SIZE = 50;
const CURSOR = /^(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d\.\d{3})_(.+)$/;

// One page of traces of the given projects, newest first. `next` is null on the last page.
export async function getTraces(projectIds: string[], filters: TraceFilters = {}) {
    if (projectIds.length === 0) return { traces: [], next: null };

    const { search, status, hours, user, session, tag, before } = filters;
    const where = ['project_id IN {projects:Array(String)}'];
    if (search) {
        where.push('(name ILIKE {q:String} OR user_id ILIKE {q:String} OR input ILIKE {q:String} OR output ILIKE {q:String})');
    }
    if (status) where.push(status === 'ok' ? "status = 'ok'" : "status != 'ok'");
    if (hours) where.push('timestamp >= now64(3) - toIntervalHour({hours:UInt32})');
    if (user) where.push('user_id = {user:String}');
    if (session) where.push('session_id = {session:String}');
    if (tag) where.push('has(tags, {tag:String})');
    // Continues after the last trace shown, so new traces coming in do not shift the pages
    const cursor = before?.match(CURSOR);
    if (cursor) where.push("(timestamp, trace_id) < ({time:DateTime64(3, 'UTC')}, {id:String})");

    const result = await clickhouse.query({
        query: `SELECT * FROM traces WHERE ${where.join(' AND ')}
       ORDER BY timestamp DESC, trace_id DESC LIMIT ${PAGE_SIZE + 1}`,
        query_params: {
            projects: projectIds,
            q: `%${search}%`,
            hours,
            user,
            session,
            tag,
            time: cursor?.[1],
            id: cursor?.[2],
        },
        format: 'JSONEachRow',
    });

    // The extra row only tells whether there is another page
    const rows = await result.json<TraceRecord>();
    const traces = rows.slice(0, PAGE_SIZE);
    const last = traces[traces.length - 1];
    return { traces, next: rows.length > PAGE_SIZE ? `${last.timestamp}_${last.trace_id}` : null };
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