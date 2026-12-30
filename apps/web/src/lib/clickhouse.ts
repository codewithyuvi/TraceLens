import { createClient } from '@clickhouse/client';
import { timed } from './metrics';
import type { TokenUsage } from './pricing';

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

// The tables can briefly hold two copies of a trace or step that arrived twice, until
// ClickHouse merges them. FINAL makes every read see one.

const CURSOR = /^(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d\.\d{3})_(.+)$/;

// One page of traces of the given projects, newest first. `next` is null on the last page.
export const getTraces = timed('traces', async function getTraces(projectIds: string[], filters: TraceFilters = {}) {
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
        query: `SELECT * FROM traces FINAL WHERE ${where.join(' AND ')}
       ORDER BY timestamp DESC, trace_id DESC LIMIT ${PAGE_SIZE + 1}`,
        query_params: {
            projects: projectIds,
            // % and _ are wildcards in ILIKE, so they are escaped to be searched as themselves
            q: `%${search?.replace(/[\\%_]/g, '\\$&')}%`,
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
});

const TOKEN_SUMS = `toFloat64(sum(prompt_tokens)) AS prompt_tokens,
    toFloat64(sum(completion_tokens)) AS completion_tokens,
    toFloat64(sumIf(o.total_tokens, o.prompt_tokens + o.completion_tokens = 0)) AS unsplit_tokens`;

// Tokens per model for each of the given traces
export const getTokenUsage = timed('token-usage', async function getTokenUsage(projectIds: string[], traceIds: string[]) {
    if (projectIds.length === 0 || traceIds.length === 0) return [];
    const result = await clickhouse.query({
        query: `SELECT trace_id, model, ${TOKEN_SUMS} FROM observations AS o FINAL
       WHERE project_id IN {projects:Array(String)} AND trace_id IN {traces:Array(String)}
       GROUP BY trace_id, model`,
        query_params: { projects: projectIds, traces: traceIds },
        format: 'JSONEachRow',
    });
    return result.json<TokenUsage & { trace_id: string }>();
});

// Requests and tokens of the last days, today included, or of the last 24 hours when days is 1.
// A bucket is one local day ("2026-12-17") or hour ("2026-12-17 09").
export const getOverview = timed('overview', async function getOverview(projectIds: string[], days: number, tz: string) {
    if (projectIds.length === 0) return { traces: [], usage: [] };
    const hourly = days === 1;
    const bucket = (column: string) =>
        `formatDateTime(${column}, '${hourly ? '%Y-%m-%d %H' : '%Y-%m-%d'}', {tz:String}) AS bucket`;
    const start = hourly
        ? 'toStartOfHour(now({tz:String})) - toIntervalHour(23)'
        : 'toStartOfDay(now({tz:String})) - toIntervalDay({days:UInt8} - 1)';
    const params = { query_params: { projects: projectIds, days, tz }, format: 'JSONEachRow' as const };

    const [traces, usage] = await Promise.all([
        clickhouse.query({
            query: `SELECT ${bucket('timestamp')}, toFloat64(count()) AS requests,
         toFloat64(countIf(status != 'ok')) AS errors, sum(latency_ms) AS latency_ms
       FROM traces FINAL WHERE project_id IN {projects:Array(String)} AND timestamp >= ${start}
       GROUP BY bucket`,
            ...params,
        }),
        clickhouse.query({
            query: `SELECT ${bucket('start_time')}, model, toFloat64(count()) AS calls, ${TOKEN_SUMS}
       FROM observations AS o FINAL
       WHERE project_id IN {projects:Array(String)} AND start_time >= ${start} AND o.total_tokens > 0
       GROUP BY bucket, model`,
            ...params,
        }),
    ]);

    return {
        traces: await traces.json<{ bucket: string; requests: number; errors: number; latency_ms: number }>(),
        usage: await usage.json<TokenUsage & { bucket: string; calls: number }>(),
    };
});

export async function deleteProjectTraces(projectId: string) {
    for (const table of ['traces', 'observations']) {
        await clickhouse.command({
            query: `DELETE FROM ${table} WHERE project_id = {project:String}`,
            query_params: { project: projectId },
        });
    }
}

// Fetch a single trace and all its observations (spans/generations)
export const getTraceById = timed('trace', async function getTraceById(projectIds: string[], traceId: string) {
    if (projectIds.length === 0) return { trace: null, observations: [] };
    const traceRes = await clickhouse.query({
        query: `SELECT * FROM traces FINAL
       WHERE project_id IN {projects:Array(String)} AND trace_id = {id:String} LIMIT 1`,
        query_params: { projects: projectIds, id: traceId },
        format: 'JSONEachRow',
    });
    const traces = await traceRes.json<TraceRecord>();
    const trace = traces[0] ?? null;

    if (!trace) return { trace: null, observations: [] };

    const obsRes = await clickhouse.query({
        query: `SELECT * FROM observations FINAL
       WHERE project_id = {project:String} AND trace_id = {id:String} ORDER BY start_time ASC`,
        query_params: { project: trace.project_id, id: traceId },
        format: 'JSONEachRow',
    });
    const observations = await obsRes.json<ObservationRecord>();

    return { trace, observations };
});