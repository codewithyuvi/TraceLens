// Logs and error reports for every TraceLens app (docs/logs.md).
//
// Each log line is one JSON object with the time, level, app and request id, so logs can be
// searched and filtered. In development they're plain text, easier to read in a terminal.
// Errors also go to an error tracker when SENTRY_DSN is set: Sentry, a self-hosted GlitchTip, or
// any tracker that works with the Sentry SDKs. With no DSN, nothing is sent anywhere.
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import * as Sentry from '@sentry/node';

export type Level = 'debug' | 'info' | 'warn' | 'error';
const RANK: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40 };

export interface LogFields {
    // The error itself: its name, message and stack are logged and reported
    err?: unknown;
    // When the error comes from several requests, as a worker batch does
    requestIds?: string[];
    // Set false to log an error without reporting it
    report?: boolean;
    [key: string]: unknown;
}

// ---------- Request ids ----------

const context = new AsyncLocalStorage<{ requestId: string }>();

// The id of the request being handled, if any. Logs and error reports include it on their own.
export const currentRequestId = () => context.getStore()?.requestId;

// Runs the code that handles one request with its id
export const withRequestId = <T>(requestId: string, run: () => T): T => context.run({ requestId }, run);

// Caddy gives each request an id in X-Request-Id. Anything that doesn't look like an id is
// replaced with a new one, so a client can't fill logs with its own text.
const ID = /^[A-Za-z0-9._:-]{8,128}$/;
export const requestIdFrom = (header: string | null | undefined) => (header && ID.test(header) ? header : randomUUID());

// ---------- Error tracker ----------

// Asked of Sentry itself, not kept here: Next.js can load this file more than once, and the copy
// that started tracking may not be the one that reports.
const tracking = () => Sentry.isInitialized();

// Starts sending errors to the tracker at SENTRY_DSN, if set. Returns whether it did.
export function startErrorTracking(service: string) {
    const dsn = process.env.SENTRY_DSN?.trim();
    if (!dsn || tracking()) return tracking();
    Sentry.init({
        dsn,
        environment: process.env.SENTRY_ENVIRONMENT || process.env.NODE_ENV || 'development',
        release: process.env.SENTRY_RELEASE || undefined,
        // Sends reports through another app when this one can't reach the internet, as the
        // worker does through the ingest API in docker-compose.prod.yml
        tunnel: process.env.SENTRY_TUNNEL?.trim() || undefined,
        // Only the error, its stack and the details we add. Requests hold API keys, and traces can
        // hold personal data, so no headers, cookies, bodies, queries or variable values are sent.
        dataCollection: {
            userInfo: false,
            cookies: false,
            httpHeaders: false,
            httpBodies: [],
            urlQueryParams: false,
            graphQL: { document: false, variables: false },
            genAI: { inputs: false, outputs: false },
            mcp: { inputs: false, outputs: false },
            databaseQueryData: false,
            queues: false,
            stackFrameVariables: false,
        },
        initialScope: { tags: { service } },
    });
    return true;
}

// Sends the reports still waiting, before the app exits
export const flushErrorReports = (timeoutMs = 2000) => (tracking() ? Sentry.flush(timeoutMs) : Promise.resolve(true));

function report(message: string, fields: LogFields) {
    if (!tracking() || fields.report === false) return;
    const { err, requestIds, report: _report, ...extra } = fields;
    Sentry.withScope((scope) => {
        const ids = requestIds?.length ? [...new Set(requestIds)] : [currentRequestId()].filter((id): id is string => !!id);
        // Searchable in the tracker; the full list is kept with the report
        if (ids.length > 0) scope.setTag('request_id', ids[0]);
        if (ids.length > 1) scope.setTag('request_count', String(ids.length));
        if (ids.length > 0) scope.setContext('requests', { ids });
        scope.setContext('details', { message, ...extra });
        if (err instanceof Error) Sentry.captureException(err);
        else Sentry.captureMessage(err ? `${message}: ${String(err)}` : message, 'error');
    });
}

// ---------- Logger ----------

const errorFields = (err: unknown) =>
    err instanceof Error ? { type: err.name, message: err.message, stack: err.stack } : { message: String(err) };

let output = (line: string, level: Level): void => {
    (level === 'error' || level === 'warn' ? process.stderr : process.stdout).write(line + '\n');
};

// Tests read what would be written
export function setLogOutput(write: (line: string, level: Level) => void) {
    output = write;
}

function textLine(level: Level, service: string, msg: string, entry: Record<string, unknown>) {
    const { time, err, ...rest } = entry;
    const extras = Object.entries(rest)
        .map(([k, v]) => `${k}=${typeof v === 'string' ? v : JSON.stringify(v)}`)
        .join(' ');
    const stack = err ? `\n${(err as { stack?: string; message: string }).stack ?? (err as { message: string }).message}` : '';
    return `${String(time).slice(11, 19)} ${level.toUpperCase().padEnd(5)} [${service}] ${msg}${extras ? ` ${extras}` : ''}${stack}`;
}

// A logger for one app, such as createLogger('worker')
export function createLogger(service: string) {
    function log(level: Level, msg: string, fields: LogFields = {}) {
        const min = RANK[process.env.LOG_LEVEL as Level] ?? RANK.info;
        if (RANK[level] >= min) {
            const { err, report: _report, requestIds, ...rest } = fields;
            const requestId = currentRequestId();
            const entry: Record<string, unknown> = {
                time: new Date().toISOString(),
                level,
                service,
                msg,
                ...(requestId ? { requestId } : {}),
                ...(requestIds?.length ? { requestIds } : {}),
                ...rest,
                ...(err !== undefined ? { err: errorFields(err) } : {}),
            };
            const format = process.env.LOG_FORMAT || (process.env.NODE_ENV === 'production' ? 'json' : 'text');
            if (format === 'text') {
                const { level: _l, service: _s, msg: _m, ...shown } = entry;
                output(textLine(level, service, msg, shown), level);
            } else {
                output(JSON.stringify(entry), level);
            }
        }
        if (level === 'error') report(msg, fields);
    }
    return {
        debug: (msg: string, fields?: LogFields) => log('debug', msg, fields),
        info: (msg: string, fields?: LogFields) => log('info', msg, fields),
        warn: (msg: string, fields?: LogFields) => log('warn', msg, fields),
        // Also sends the error to the tracker, with the request id
        error: (msg: string, fields?: LogFields) => log('error', msg, fields),
    };
}

export type Logger = ReturnType<typeof createLogger>;
