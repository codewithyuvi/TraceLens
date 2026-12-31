import type { ClickHouseClient } from '@clickhouse/client';
import { createLogger } from '@llm-obs/db';

const log = createLogger('worker');

// The same event can arrive twice: an SDK sends a batch again when it got no answer to the
// first try, and the worker saves a batch again when it restarts before Kafka records it as
// done. ReplacingMergeTree keeps one row per sort key, so a copy is dropped when ClickHouse
// merges the table, and readers use FINAL to see one row before that.
// Migration 1 (migrations.ts) creates them. Change them only through a new migration.
export const TABLES: Record<'traces' | 'observations', { columns: string; engine: string }> = {
    traces: {
        columns: `
    trace_id      String,
    project_id    String,
    name          String,
    user_id       Nullable(String),
    session_id    Nullable(String),
    input         String,
    output        String,
    metadata      String,
    tags          Array(String),
    status        LowCardinality(String) DEFAULT 'ok',
    total_tokens  UInt32 DEFAULT 0,
    latency_ms    Float64 DEFAULT 0,
    timestamp     DateTime64(3, 'UTC') DEFAULT now64(3),
    inserted_at   DateTime64(3, 'UTC') DEFAULT now64(3)`,
        engine: `ReplacingMergeTree(inserted_at)
PARTITION BY toYYYYMM(timestamp)
ORDER BY (project_id, timestamp, trace_id)`,
    },
    observations: {
        columns: `
    span_id           String,
    trace_id          String,
    project_id        String,
    parent_span_id    Nullable(String),
    type              LowCardinality(String),
    name              String,
    model             Nullable(String),
    input             String,
    output            String,
    metadata          String,
    prompt_tokens     UInt32 DEFAULT 0,
    completion_tokens UInt32 DEFAULT 0,
    total_tokens      UInt32 DEFAULT 0,
    status            LowCardinality(String) DEFAULT 'ok',
    start_time        DateTime64(3, 'UTC'),
    end_time          DateTime64(3, 'UTC'),
    latency_ms        Float64 DEFAULT 0,
    inserted_at       DateTime64(3, 'UTC') DEFAULT now64(3)`,
        engine: `ReplacingMergeTree(inserted_at)
PARTITION BY toYYYYMM(start_time)
ORDER BY (project_id, trace_id, start_time, span_id)`,
    },
};

const createTable = (clickhouse: ClickHouseClient, name: string, table: (typeof TABLES)['traces']) =>
    clickhouse.command({ query: `CREATE TABLE IF NOT EXISTS ${name} (${table.columns}\n)\nENGINE = ${table.engine}` });

async function engineOf(clickhouse: ClickHouseClient, name: string) {
    const result = await clickhouse.query({
        query: 'SELECT engine FROM system.tables WHERE database = currentDatabase() AND name = {name:String}',
        query_params: { name },
        format: 'JSONEachRow',
    });
    return (await result.json<{ engine: string }>())[0]?.engine ?? null;
}

// Creates the tables, and moves tables made before duplicates were removed to the new
// engine, keeping their rows. Runs before the worker reads from Kafka, so nothing is
// written to a table while it moves.
export async function ensureTables(clickhouse: ClickHouseClient) {
    for (const [name, table] of Object.entries(TABLES)) {
        const engine = await engineOf(clickhouse, name);
        if (engine === null) {
            await createTable(clickhouse, name, table);
            log.info(`Created ClickHouse table "${name}"`);
            continue;
        }
        if (engine === 'ReplacingMergeTree') continue;

        const moving = `${name}_dedup`;
        const columns = table.columns
            .split('\n')
            .map((line) => line.trim().split(/\s+/)[0])
            .filter((column) => column && column !== 'inserted_at')
            .join(', ');
        const started = Date.now();
        await clickhouse.command({ query: `DROP TABLE IF EXISTS ${moving}` }); // Left by a move that stopped
        await createTable(clickhouse, moving, table);
        await clickhouse.command({ query: `INSERT INTO ${moving} (${columns}) SELECT ${columns} FROM ${name}` });
        await clickhouse.command({ query: `EXCHANGE TABLES ${name} AND ${moving}` });
        await clickhouse.command({ query: `DROP TABLE ${moving}` });
        // Drops the copies already saved now, instead of at ClickHouse's next merge
        await clickhouse.command({ query: `OPTIMIZE TABLE ${name} FINAL` });
        log.info(`Moved "${name}" to ReplacingMergeTree, which drops duplicates`, { ms: Date.now() - started });
    }
}
