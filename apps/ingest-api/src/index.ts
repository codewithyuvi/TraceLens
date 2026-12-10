import express from 'express';
import { prisma } from '@llm-obs/db';
import { connectKafka, publishEvents } from './kafka';

const app = express();
const PORT = Number(process.env.INGEST_PORT || 4000);

app.use(express.json({ limit: '2mb' }));

// In-memory cache: apiKey -> projectId
const apiKeyCache = new Map<string, string>();

async function resolveProjectId(apiKey: string): Promise<string | null> {
    if (apiKeyCache.has(apiKey)) {
        return apiKeyCache.get(apiKey)!;
    }

    const record = await prisma.apiKey.findUnique({
        where: { key: apiKey },
        select: { projectId: true },
    });

    if (!record) return null;

    apiKeyCache.set(apiKey, record.projectId);
    return record.projectId;
}

app.get('/health', (_req, res) => {
    res.json({ status: 'ok', service: 'ingest-api' });
});

app.post('/v1/traces', async (req, res) => {
    const apiKey = req.header('x-api-key');
    if (!apiKey) {
        res.status(401).json({ error: 'Missing x-api-key header' });
        return;
    }

    const projectId = await resolveProjectId(apiKey);
    if (!projectId) {
        res.status(401).json({ error: 'Invalid API key' });
        return;
    }

    const { events } = req.body as {
        events?: Array<{ kind: string; data: Record<string, unknown> }>;
    };

    if (!Array.isArray(events) || events.length === 0) {
        res.status(400).json({ error: 'events must be a non-empty array' });
        return;
    }

    try {
        await publishEvents(projectId, events);
        res.status(202).json({ accepted: events.length });
    } catch (err) {
        console.error('[ingest-api] Failed to publish to Kafka:', err);
        res.status(500).json({ error: 'Failed to enqueue events' });
    }
});

async function start() {
    await connectKafka();
    app.listen(PORT, () => {
        console.log(`[ingest-api] Listening on http://localhost:${PORT}`);
    });
}

start().catch((err) => {
    console.error('[ingest-api] Startup error:', err);
    process.exit(1);
});