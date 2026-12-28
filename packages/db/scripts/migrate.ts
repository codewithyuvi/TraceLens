// npm run db:migrate runs this, then the ClickHouse migrations. Safe to run any time: it applies
// only the migrations the database does not have yet.
import { migratePostgres } from '../src/migrate';

migratePostgres().catch((err) => {
    console.error(`[db] ${err instanceof Error ? err.message : err}`);
    process.exitCode = 1;
});
