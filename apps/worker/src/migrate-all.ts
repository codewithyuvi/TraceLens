// Brings Postgres and ClickHouse up to date, then stops. The production Compose file runs this
// once before the apps start (see docs/deploy.md); locally, `npm run db:migrate` does the same.
import { migratePostgres } from '@llm-obs/db/src/migrate';
import { clickhouse } from './clickhouse';
import { migrateClickHouse } from './migrate';

async function main() {
    await migratePostgres();
    console.log('[migrate] Postgres is up to date');
    const ran = await migrateClickHouse();
    if (ran.length === 0) console.log('[migrate] ClickHouse is up to date');
}

main()
    .catch((err) => {
        console.error(`[migrate] ${err instanceof Error ? err.message : err}`);
        process.exitCode = 1;
    })
    .finally(() => clickhouse.close());
