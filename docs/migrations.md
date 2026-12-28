# Database migrations

A migration is one numbered change to the tables, such as adding a column. Each database records which ones it already has, so an upgrade applies only the new ones and keeps all data.

```bash
npm run db:migrate
```

This brings both databases up to date. It's safe to run any time; with nothing new, it changes nothing. Run it after every update, before starting the new version of the apps.

## Postgres

Postgres uses [Prisma migrations](https://www.prisma.io/docs/orm/prisma-migrate), in `packages/db/prisma/migrations/`. Prisma records the ones it applied in the `_prisma_migrations` table.

**Installs from before migrations** were made with `prisma db push`, so they have no such record. `db:migrate` handles them on its first run:

1. It compares the tables with the first migration (`20261228000000_init`).
2. If they're behind, it adds the missing tables and columns, as `db push` did. It stops instead of deleting anything.
3. It records the first migration as applied, then applies any newer ones.

`packages/db/prisma/baseline/schema.prisma` is a frozen copy of the tables as the first migration made them, used for that comparison. Never edit it.

### Changing a Postgres table

1. Edit `packages/db/prisma/schema.prisma`.
2. Make the migration from your change, against your local database:

   ```bash
   npm run db:new-migration -- add_project_color
   ```

   This writes `packages/db/prisma/migrations/<date>_add_project_color/migration.sql` and applies it locally. Read the SQL: it's what every install will run.
3. Commit the migration folder with the schema change.

Never edit a migration that has been released: installs that already ran it would never see the change. Make a new one instead. Don't use `prisma db push` anymore: it changes tables without recording a migration.

## ClickHouse

ClickHouse migrations are a numbered list in `apps/worker/src/migrations.ts`, recorded in the `schema_migrations` table. The worker runs any missing ones when it starts, before it reads from Kafka, and `npm run db:migrate` runs them too.

Migration 1 creates the `traces` and `observations` tables. It also moves tables from the oldest installs to `ReplacingMergeTree`, which drops duplicate events, keeping their rows. Run one worker the first time an upgrade includes a migration that moves a table.

### Changing a ClickHouse table

Add a migration at the end of the list with the next number:

```ts
{
    version: 2,
    name: 'Add environment to traces',
    up: (ch) => ch.command({ query: `ALTER TABLE traces ADD COLUMN IF NOT EXISTS environment LowCardinality(String) DEFAULT ''` }),
},
```

- Make it safe to run twice (`IF NOT EXISTS`, `IF EXISTS`). ClickHouse has no transactions, and two workers starting together can both run it.
- Never edit, remove or renumber a released migration.
- Update the code that writes and reads the table in the same change.

## Tests

`apps/web/tests/integration/migrations.test.ts` checks upgrades on throwaway databases it creates and drops:
- a new database;
- an install made with `db push`;
- an older `db push` install that's missing tables;
- an upgrade that adds a migration, keeping the rows.

ClickHouse gets the same kind of checks. The backup test (`npm run backup:restore-test`) creates its tables with the migrations, and checks that the migration records come back after a restore.
