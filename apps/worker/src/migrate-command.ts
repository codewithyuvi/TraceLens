// npm run db:migrate runs this after the Postgres migrations
import { clickhouse } from './clickhouse';
import { migrateClickHouse } from './migrate';

migrateClickHouse()
    .then((ran) => {
        if (ran.length === 0) console.log('[worker] ClickHouse is up to date');
    })
    .catch((err) => {
        console.error(`[worker] ClickHouse migrations failed: ${err instanceof Error ? err.message : err}`);
        process.exitCode = 1;
    })
    .finally(() => clickhouse.close());
