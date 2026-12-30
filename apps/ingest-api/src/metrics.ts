// The ingest API's numbers for Prometheus, served at http://localhost:4000/metrics
// (docs/monitoring.md). Not under /v1, so the HTTPS proxy does not make it public.
import type { NextFunction, Request, Response } from 'express';
import { Counter, Histogram, Registry, collectDefaultMetrics } from 'prom-client';

export const registry = new Registry();
// Memory, CPU and event-loop delay of the ingest process
collectDefaultMetrics({ register: registry });

const requests = new Counter({
    name: 'tracelens_ingest_requests_total',
    help: 'Requests answered, by route and status code',
    labelNames: ['route', 'status'],
    registers: [registry],
});
const requestSeconds = new Histogram({
    name: 'tracelens_ingest_request_duration_seconds',
    help: 'How long requests take to answer',
    labelNames: ['route'],
    buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5],
    registers: [registry],
});
const events = new Counter({
    name: 'tracelens_ingest_events_total',
    help: 'Events queued in Kafka, from the SDKs or OpenTelemetry',
    labelNames: ['source'],
    registers: [registry],
});
const kafkaFailures = new Counter({
    name: 'tracelens_ingest_kafka_failures_total',
    help: 'Requests whose events Kafka could not take',
    registers: [registry],
});

// Start every series at 0, so rates work from the first scrape
for (const source of ['sdk', 'otel']) events.inc({ source }, 0);
kafkaFailures.inc(0);

// Not traffic: Docker's health checks and Prometheus's reads
const NOT_COUNTED = new Set(['/health', '/metrics']);

// Counts each request when its answer is sent. The route is its pattern, such as
// /v1/prompts/:name, so prompt names don't each make a series; requests that matched no route,
// or were turned away before one (such as by the IP limit), count as "other".
export function countRequests(req: Request, res: Response, next: NextFunction) {
    if (NOT_COUNTED.has(req.path)) return next();
    const done = requestSeconds.startTimer();
    res.on('finish', () => {
        const route = req.route ? `${req.baseUrl}${req.route.path}` : 'other';
        requests.inc({ route, status: String(res.statusCode) });
        done({ route });
    });
    next();
}

export function countEvents(source: 'sdk' | 'otel', count: number) {
    events.inc({ source }, count);
}

export function countKafkaFailure() {
    kafkaFailures.inc();
}
