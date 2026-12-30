// The worker's numbers for Prometheus, served at http://localhost:4001/metrics (docs/monitoring.md)
import { Counter, Gauge, Histogram, Registry, collectDefaultMetrics } from 'prom-client';

export const registry = new Registry();
// Memory, CPU and event-loop delay of the worker process
collectDefaultMetrics({ register: registry });

const TABLES = ['traces', 'observations'];

const saved = new Counter({
    name: 'tracelens_worker_events_saved_total',
    help: 'Events saved to ClickHouse',
    labelNames: ['table'],
    registers: [registry],
});
const deadLettered = new Counter({
    name: 'tracelens_worker_events_dead_lettered_total',
    help: 'Events the worker could not read or save, sent to the dead-letter topic',
    registers: [registry],
});
const insertFailures = new Counter({
    name: 'tracelens_worker_insert_failures_total',
    help: 'ClickHouse inserts that failed, including ones tried again',
    labelNames: ['table'],
    registers: [registry],
});
const insertSeconds = new Histogram({
    name: 'tracelens_worker_insert_duration_seconds',
    help: 'How long ClickHouse inserts take',
    labelNames: ['table'],
    buckets: [0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10],
    registers: [registry],
});
export const consumerReading = new Gauge({
    name: 'tracelens_worker_consumer_reading',
    help: '1 while the worker is reading from Kafka, 0 while it starts, restarts or has stopped',
    registers: [registry],
});

// Start every series at 0, so rates work from the first scrape
for (const table of TABLES) {
    saved.inc({ table }, 0);
    insertFailures.inc({ table }, 0);
}
deadLettered.inc(0);
consumerReading.set(0);

// Wraps a ClickHouse insert so it is timed and its failures are counted
export function timedInsert<T>(table: string, insert: (rows: T[]) => Promise<void>) {
    return async (rows: T[]) => {
        const done = insertSeconds.startTimer({ table });
        try {
            await insert(rows);
        } catch (err) {
            insertFailures.inc({ table });
            throw err;
        } finally {
            done();
        }
    };
}

// Counts what one batch saved and dead-lettered
export function countBatch(result: { traces: number; observations: number; dead: number }) {
    saved.inc({ table: 'traces' }, result.traces);
    saved.inc({ table: 'observations' }, result.observations);
    deadLettered.inc(result.dead);
}

// Lag is read from Kafka each time Prometheus asks, so it is current
let readLag: () => Promise<{ partition: number; lag: number }[]> = async () => [];

export function setLagReader(read: typeof readLag) {
    readLag = read;
}

new Gauge({
    name: 'tracelens_worker_consumer_lag',
    help: 'Events waiting in Kafka that the worker has not read yet, per partition',
    labelNames: ['partition'],
    registers: [registry],
    async collect() {
        this.reset();
        try {
            for (const { partition, lag } of await readLag()) this.set({ partition: String(partition) }, lag);
        } catch {
            // Kafka can't be reached: no figure, rather than an old one that looks current
        }
    },
});
