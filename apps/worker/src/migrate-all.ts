// Brings Postgres and ClickHouse up to date, then stops. The production Compose file runs this
// once before the apps start (see docs/deploy.md); locally, `npm run db:migrate` does the same.
import { createLogger, flushErrorReports, startErrorTracking } from '@llm-obs/db';
import { migratePostgres } from '@llm-obs/db/src/migrate';
import { clickhouse } from './clickhouse';
import { migrateClickHouse } from './migrate';

startErrorTracking('migrate');
const log = createLogger('migrate');

async function main() {
    await migratePostgres();
    log.info('Postgres is up to date');
    const ran = await migrateClickHouse(clickhouse, undefined, (message) => log.info(message));
    if (ran.length === 0) log.info('ClickHouse is up to date');
}

main()
    .catch(async (err) => {
        log.error('Migrations failed', { err });
        await flushErrorReports();
        process.exitCode = 1;
    })
    .finally(() => clickhouse.close());
