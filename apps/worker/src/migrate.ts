import type { ClickHouseClient } from '@clickhouse/client';
import { clickhouse as defaultClient } from './clickhouse';
import { MIGRATIONS, type Migration } from './migrations';
import { createLogger } from '@llm-obs/db';

// Runs the ClickHouse migrations the database does not have yet, in order, and records each.
// The worker runs this when it starts; `npm run db:migrate` runs it too. Returns the versions it ran.
const logger = createLogger('worker');

export async function migrateClickHouse(
    clickhouse: ClickHouseClient = defaultClient,
    migrations: Migration[] = MIGRATIONS,
    log = (message: string) => logger.info(message)
) {
    const versions = migrations.map((m) => m.version);
    if (new Set(versions).size !== versions.length) throw new Error('Two ClickHouse migrations have the same version');

    await clickhouse.command({
        query: `CREATE TABLE IF NOT EXISTS schema_migrations (
    version    UInt32,
    name       String,
    applied_at DateTime64(3, 'UTC') DEFAULT now64(3)
)
ENGINE = MergeTree
ORDER BY version`,
    });
    const result = await clickhouse.query({ query: 'SELECT DISTINCT version FROM schema_migrations', format: 'JSONEachRow' });
    const applied = new Set((await result.json<{ version: number }>()).map((row) => Number(row.version)));

    const unknown = [...applied].filter((v) => !versions.includes(v));
    if (unknown.length > 0) {
        log(`[worker] ClickHouse has migrations this worker does not know (${unknown.join(', ')}). Is this an older version of TraceLens?`);
    }

    const ran: number[] = [];
    for (const migration of [...migrations].sort((a, b) => a.version - b.version)) {
        if (applied.has(migration.version)) continue;
        const started = Date.now();
        await migration.up(clickhouse);
        await clickhouse.insert({ table: 'schema_migrations', values: [{ version: migration.version, name: migration.name }], format: 'JSONEachRow' });
        log(`[worker] ClickHouse migration ${migration.version} done: ${migration.name} (${Date.now() - started} ms)`);
        ran.push(migration.version);
    }
    return ran;
}
