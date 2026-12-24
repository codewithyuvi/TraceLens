import { Kafka } from 'kafkajs';
import {
    insertTraces,
    insertObservations,
    type TraceRow,
    type ObservationRow,
} from './clickhouse';
import { startRetention } from './retention';
import { ensureSchema } from './schema';

const brokers = (process.env.KAFKA_BROKERS || '127.0.0.1:9092').split(',');
const topic = process.env.KAFKA_TRACE_TOPIC || 'llm-traces';

const kafka = new Kafka({
    clientId: 'llm-obs-worker',
    brokers,
});

const consumer = kafka.consumer({ groupId: 'llm-obs-worker-group' });

// Convert ISO timestamp to ClickHouse DateTime64(3) format. Without one, the time Kafka
// received the event is used: it stays the same when the event is delivered again, so the
// copy is still recognised as one.
function toCHTime(iso: string | undefined, received: Date): string {
    const d = iso ? new Date(iso) : received;
    return d.toISOString().replace('T', ' ').replace('Z', '');
}

function safeJson(val: unknown): string {
    if (val === undefined || val === null) return '';
    return typeof val === 'string' ? val : JSON.stringify(val);
}

async function ensureTopic() {
    const admin = kafka.admin();
    await admin.connect();
    const topics = await admin.listTopics();
    if (!topics.includes(topic)) {
        await admin.createTopics({
            topics: [{ topic, numPartitions: 1, replicationFactor: 1 }],
        });
        console.log(`[worker] Created Kafka topic "${topic}"`);
    }
    await admin.disconnect();
}

async function start() {
    await ensureSchema();
    await ensureTopic();
    await consumer.connect();
    await consumer.subscribe({ topic, fromBeginning: true });
    console.log(`[worker] Subscribed to topic "${topic}" on ${brokers.join(', ')}`);
    startRetention();

    await consumer.run({
        eachBatch: async ({ batch }) => {
            const traces: TraceRow[] = [];
            const observations: ObservationRow[] = [];

            for (const message of batch.messages) {
                if (!message.value) continue;
                const received = new Date(Number(message.timestamp));

                try {
                    const parsed = JSON.parse(message.value.toString()) as {
                        projectId: string;
                        kind: 'trace' | 'observation';
                        data: Record<string, any>;
                    };

                    const { projectId, kind, data } = parsed;

                    if (kind === 'trace') {
                        traces.push({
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
                        });
                    } else if (kind === 'observation') {
                        observations.push({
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
                        });
                    }
                } catch (err) {
                    console.error('[worker] Failed to parse message:', err);
                }
            }

            if (traces.length > 0) await insertTraces(traces);
            if (observations.length > 0) await insertObservations(observations);

            if (traces.length > 0 || observations.length > 0) {
                console.log(
                    `[worker] Inserted ${traces.length} traces, ${observations.length} observations into ClickHouse`
                );
            }
        },
    });
}

start().catch((err) => {
    console.error('[worker] Startup error:', err);
    process.exit(1);
});