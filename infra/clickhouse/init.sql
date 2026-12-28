-- Runs once, when ClickHouse starts with an empty data folder. The tables are made by the
-- worker's migrations (apps/worker/src/migrations.ts): `npm run db:migrate`, or the worker
-- when it starts.
CREATE DATABASE IF NOT EXISTS llm_obs;
