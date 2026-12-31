// npm run db:migrate runs this after the Postgres migrations
import { createLogger } from '@llm-obs/db';
import { clickhouse } from './clickhouse';
import { migrateClickHouse } from './migrate';

const log = createLogger('migrate');

migrateClickHouse(clickhouse, undefined, (message) => log.info(message))
    .then((ran) => {
        if (ran.length === 0) log.info('ClickHouse is up to date');
    })
    .catch((err) => {
        log.error('ClickHouse migrations failed', { err });
        process.exitCode = 1;
    })
    .finally(() => clickhouse.close());
