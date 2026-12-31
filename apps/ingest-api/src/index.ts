import express, { type NextFunction, type Request, type Response } from 'express';
import {
    checkSecrets,
    createLogger,
    flushErrorReports,
    hashApiKey,
    healthReport,
    prisma,
    probe,
    requestIdFrom,
    startErrorTracking,
    withRequestId,
} from '@llm-obs/db';
import { forwardEnvelope, TunnelError } from './error-tunnel';
import { connectKafka, kafkaAnswers, publishEvents } from './kafka';
import { countEvents, countKafkaFailure, countRequests, registry } from './metrics';
import { createSharedRateLimiter, limitFromEnv, redisStore } from './rate-limit';
import { trustProxy } from './proxy';
import { connectRedis, redisState } from './redis';
import { redactEvent } from './redact';
import { spansToEvents } from './otel-events';
import { decodeProtobuf, encodeProtobufResponse, OtlpError, readSpans } from './otlp';
import { checkEvents, describeProblems, type TraceEvent } from './validate';

// Errors go to the tracker at SENTRY_DSN, if set (docs/logs.md)
startErrorTracking('ingest-api');
const log = createLogger('ingest-api');

const app = express();
// Behind a proxy such as Caddy, the client's address comes from the proxy's X-Forwarded-For
app.set('trust proxy', trustProxy(process.env.TRUST_PROXY));
// On unless explicitly turned off
const REDACT = process.env.REDACT_TRACES !== 'false';
const PORT = Number(process.env.INGEST_PORT || 4000);

const MAX_EVENTS_PER_REQUEST = 1000;
const MAX_OTEL_SPANS_PER_REQUEST = 5000;

// Rate limits are counted in Redis when REDIS_URL is set, so every ingest server shares them.
// Without it, each server counts on its own.
const redis = connectRedis();
const store = redis && redisStore(redis);

// Per client address, checked before the body is read or the key is looked up,
// so floods of invalid requests stay cheap
const takeIpSlot = createSharedRateLimiter({ name: 'ip', limit: limitFromEnv(process.env.INGEST_IP_RATE_LIMIT, 2400), store });

// Each request gets an id: Caddy's, or a new one. Logs, error reports and the Kafka messages
// of this request carry it, and the answer gives it back, so a user can quote it.
app.use((req, res, next) => {
    const requestId = requestIdFrom(req.get('x-request-id'));
    res.set('X-Request-Id', requestId);
    withRequestId(requestId, next);
});

// So every answer is counted, including ones the IP limit turns away
app.use(countRequests);

app.use('/v1', async (req, res, next) => {
    const retryAfter = await takeIpSlot(req.ip ?? 'unknown');
    if (retryAfter) {
        res.status(429).set('Retry-After', String(retryAfter)).json({ error: 'Rate limit exceeded' });
        return;
    }
    next();
});

// Where the worker sends its error reports (SENTRY_TUNNEL); see error-tunnel.ts
const ERROR_REPORTS_PATH = '/internal/error-reports';

// OpenTelemetry exports and error reports are read by their own routes, which take other formats
const parseJson = express.json({ limit: '2mb' });
app.use((req, res, next) => (req.path.startsWith('/v1/otel/') || req.path === ERROR_REPORTS_PATH ? next() : parseJson(req, res, next)));

// Requests per minute that one project may send
const takeProjectSlot = createSharedRateLimiter({ name: 'project', limit: limitFromEnv(process.env.INGEST_RATE_LIMIT, 1200), store });

// Looked up on every request (not cached) so a revoked key stops working immediately
async function resolveProjectId(apiKey: string): Promise<string | null> {
    const record = await prisma.apiKey.findUnique({
        where: { keyHash: hashApiKey(apiKey) },
        select: { id: true, projectId: true, lastUsed: true },
    });

    if (!record) return null;

    // Written at most once a minute per key
    if (!record.lastUsed || Date.now() - record.lastUsed.getTime() > 60_000) {
        await prisma.apiKey.updateMany({
            where: { id: record.id },
            data: { lastUsed: new Date() },
        });
    }
    return record.projectId;
}

// Finds the project of the API key and counts the request against its limit
async function requireProject(req: Request, res: Response, next: NextFunction) {
    // OpenTelemetry tools that can only set Authorization send "Bearer <key>"
    const apiKey = req.header('x-api-key') || req.header('authorization')?.match(/^Bearer\s+(\S+)$/i)?.[1];
    if (!apiKey) {
        res.status(401).json({ error: 'Missing x-api-key header' });
        return;
    }

    let projectId: string | null;
    try {
        projectId = await resolveProjectId(apiKey);
    } catch (err) {
        log.error('Could not check an API key', { err });
        res.status(503).json({ error: 'Could not check API key' });
        return;
    }
    if (!projectId) {
        res.status(401).json({ error: 'Invalid API key' });
        return;
    }

    const retryAfter = await takeProjectSlot(projectId);
    if (retryAfter) {
        res.status(429).set('Retry-After', String(retryAfter)).json({ error: 'Rate limit exceeded' });
        return;
    }

    res.locals.projectId = projectId;
    next();
}

// 503 when Postgres (API keys, prompts) or Kafka (where traces go) does not respond
app.get('/health', async (_req, res) => {
    const [postgres, kafka] = await Promise.all([probe(() => prisma.$queryRaw`SELECT 1`), probe(kafkaAnswers)]);
    const { code, body } = healthReport('ingest-api', { postgres, kafka });
    // Ingest keeps working without Redis, so its state is reported but does not fail the check
    res.status(code).set('Cache-Control', 'no-store').json({ ...body, redis: redisState(redis) });
});

// Numbers for Prometheus (docs/monitoring.md)
app.get('/metrics', async (_req, res) => {
    res.set('Content-Type', registry.contentType).send(await registry.metrics());
});

// Error reports from the worker, passed on to the tracker at SENTRY_DSN (docs/logs.md). Outside
// /v1/, so Caddy doesn't make it public.
app.post(ERROR_REPORTS_PATH, express.raw({ type: () => true, limit: '5mb' }), async (req, res) => {
    try {
        res.status(await forwardEnvelope(Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0), process.env.SENTRY_DSN?.trim())).end();
    } catch (err) {
        if (err instanceof TunnelError) {
            res.status(err.status).json({ error: err.message });
            return;
        }
        // Not reported itself, as the tracker is what can't be reached
        log.warn('Could not pass an error report on to the tracker', { err, report: false });
        res.status(502).json({ error: 'The tracker could not be reached' });
    }
});

// The live version of a prompt
app.get('/v1/prompts/:name', requireProject, async (req, res) => {
    const name = String(req.params.name);
    try {
        const prompt = await prisma.promptVersion.findFirst({
            where: { projectId: res.locals.projectId, name, isActive: true },
            select: { name: true, version: true, template: true, model: true },
        });
        if (!prompt) {
            res.status(404).json({ error: `No live version of prompt "${name}"` });
            return;
        }
        res.json({ prompt });
    } catch (err) {
        log.error('Could not load a prompt', { err });
        res.status(503).json({ error: 'Could not load the prompt' });
    }
});

app.post('/v1/traces', requireProject, async (req, res) => {
    const projectId: string = res.locals.projectId;
    const { events } = (req.body ?? {}) as { events?: unknown };

    if (!Array.isArray(events) || events.length === 0) {
        res.status(400).json({ error: 'events must be a non-empty array' });
        return;
    }

    if (events.length > MAX_EVENTS_PER_REQUEST) {
        res.status(413).json({ error: `At most ${MAX_EVENTS_PER_REQUEST} events per request` });
        return;
    }

    // One bad event rejects the request, so nothing half-sent is stored
    const problems = checkEvents(events);
    if (problems.length > 0) {
        res.status(400).json(describeProblems(problems));
        return;
    }

    try {
        const valid = events as TraceEvent[];
        // Redact before queuing, so secrets never reach Kafka or ClickHouse
        await publishEvents(projectId, REDACT ? valid.map(redactEvent) : valid);
        countEvents('sdk', valid.length);
        res.status(202).json({ accepted: events.length });
    } catch (err) {
        countKafkaFailure();
        log.error('Could not queue events in Kafka', { err, events: events.length });
        res.status(500).json({ error: 'Failed to enqueue events' });
    }
});

// OpenTelemetry (OTLP over HTTP), so apps in any language can send traces.
// Exporters are pointed at http://<host>:4000/v1/otel and add /v1/traces themselves.
app.post(
    '/v1/otel/v1/traces',
    requireProject,
    express.raw({ type: () => true, limit: '10mb' }),
    async (req, res) => {
        const contentType = (req.header('content-type') || '').split(';')[0].trim().toLowerCase();
        const isJson = contentType === 'application/json';
        if (!isJson && contentType !== 'application/x-protobuf') {
            res.status(415).json({ error: 'Send application/x-protobuf or application/json' });
            return;
        }
        const body: Buffer = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);

        let spans, rejected;
        try {
            ({ spans, rejected } = readSpans(isJson ? JSON.parse(body.toString('utf8') || '{}') : decodeProtobuf(body)));
        } catch (err) {
            const reason = err instanceof OtlpError ? err.message : 'not valid OTLP';
            res.status(400).json({ error: `Could not read the export: ${reason}` });
            return;
        }
        if (spans.length > MAX_OTEL_SPANS_PER_REQUEST) {
            res.status(413).json({ error: `At most ${MAX_OTEL_SPANS_PER_REQUEST} spans per request` });
            return;
        }

        try {
            const events = spansToEvents(spans);
            if (events.length > 0) await publishEvents(res.locals.projectId, REDACT ? events.map(redactEvent) : events);
            countEvents('otel', events.length);
        } catch (err) {
            countKafkaFailure();
            log.error('Could not queue OpenTelemetry spans in Kafka', { err, spans: spans.length });
            // 503 tells exporters to send it again later
            res.status(503).json({ error: 'Failed to enqueue spans' });
            return;
        }

        const message = rejected > 0 ? `${rejected} spans had no valid trace or span id` : '';
        if (isJson) {
            res.status(200).json(rejected > 0 ? { partialSuccess: { rejectedSpans: String(rejected), errorMessage: message } } : {});
        } else {
            res.status(200).type('application/x-protobuf').send(encodeProtobufResponse(rejected, message));
        }
    }
);

// Errors no route handled. Bad JSON and too-large bodies keep their 400 and 413.
app.use((err: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) return next(err);
    const status = Number((err as { status?: number }).status);
    if (status >= 400 && status < 500) {
        res.status(status).json({ error: (err as Error).message });
        return;
    }
    log.error('Request failed', { err });
    res.status(500).json({ error: 'Internal error' });
});

async function start() {
    checkSecrets('ingest-api'); // Stops here in production if a database password is a default
    await connectKafka();
    app.listen(PORT, () => {
        log.info(`Listening on http://localhost:${PORT}`);
        log.info(
            redis
                ? 'Rate limits are shared through Redis'
                : 'Rate limits are counted in this process only; set REDIS_URL to share them between servers'
        );
    });
}

start().catch(async (err) => {
    log.error('Could not start', { err });
    await flushErrorReports();
    process.exit(1);
});