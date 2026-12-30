// The web app's numbers for Prometheus, served at /api/metrics (docs/monitoring.md). The HTTPS
// proxy does not pass that address on, so only Prometheus, inside the server, can read it.
import { Counter, Histogram, Registry, collectDefaultMetrics } from 'prom-client';

function create() {
    const registry = new Registry();
    // Memory, CPU and event-loop delay of the web server
    collectDefaultMetrics({ register: registry });
    return {
        registry,
        querySeconds: new Histogram({
            name: 'tracelens_web_query_duration_seconds',
            help: "How long the dashboard's ClickHouse queries take",
            labelNames: ['query'],
            buckets: [0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10],
            registers: [registry],
        }),
        queryFailures: new Counter({
            name: 'tracelens_web_query_failures_total',
            help: 'ClickHouse queries that failed',
            labelNames: ['query'],
            registers: [registry],
        }),
    };
}

// One set per server. Next.js can load this file more than once in development, and a metric
// can only be made once, so the set is kept on globalThis.
const shared = globalThis as typeof globalThis & { tracelensMetrics?: ReturnType<typeof create> };
export const metrics = (shared.tracelensMetrics ??= create());

// Wraps a ClickHouse query so it is timed by name, and counted when it fails
export function timed<A extends unknown[], R>(query: string, run: (...args: A) => Promise<R>) {
    return async (...args: A): Promise<R> => {
        const done = metrics.querySeconds.startTimer({ query });
        try {
            return await run(...args);
        } catch (err) {
            metrics.queryFailures.inc({ query });
            throw err;
        } finally {
            done();
        }
    };
}
