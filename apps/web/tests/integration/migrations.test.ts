// Upgrading keeps data: Postgres and ClickHouse migrations, run on throwaway databases made here
// and dropped afterwards. Needs Postgres and ClickHouse (npm run infra:up), not the apps.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, test } from 'node:test';
import { createClient } from '@clickhouse/client';
import { PrismaClient } from '@llm-obs/db';
import { FIRST_MIGRATION, migratePostgres } from '../../../../packages/db/src/migrate';
import { migrateClickHouse } from '../../../worker/src/migrate';
import { MIGRATIONS } from '../../../worker/src/migrations';
import { TABLES } from '../../../worker/src/schema';

const ROOT = path.resolve('../..');
const PRISMA_DIR = path.join(ROOT, 'packages/db/prisma');
const quiet = () => {};
const name = () => `tl_migration_test_${crypto.randomBytes(4).toString('hex')}`;

// ---------- Postgres ----------

const admin = new PrismaClient();
const databases: string[] = [];

async function newDatabase() {
    const db = name();
    await admin.$executeRawUnsafe(`CREATE DATABASE "${db}"`);
    databases.push(db);
    const url = new URL(process.env.DATABASE_URL!);
    url.pathname = `/${db}`;
    const client = new PrismaClient({ datasourceUrl: url.toString() });
    clients.push(client);
    return { url: url.toString(), client };
}
const clients: PrismaClient[] = [];

// How installs were made before migrations existed
function dbPush(url: string) {
    const result = spawnSync(process.execPath, [require.resolve('prisma/build/index.js'), 'db', 'push', '--schema', path.join(PRISMA_DIR, 'baseline/schema.prisma'), '--skip-generate'], {
        env: { ...process.env, DATABASE_URL: url },
        encoding: 'utf8',
    });
    assert.equal(result.status, 0, result.stderr);
}

const migrationsIn = async (client: PrismaClient) =>
    (await client.$queryRaw<{ migration_name: string }[]>`SELECT migration_name FROM "_prisma_migrations" WHERE finished_at IS NOT NULL ORDER BY migration_name`).map((r) => r.migration_name);
const tablesIn = async (client: PrismaClient) =>
    (await client.$queryRaw<{ tablename: string }[]>`SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY 1`).map((r) => r.tablename);
const addUser = (client: PrismaClient) =>
    client.$executeRaw`INSERT INTO "User" (id, email, "passwordHash") VALUES ('kept', 'kept@example.test', 'not-a-hash')`;
const userKept = async (client: PrismaClient) =>
    assert.deepEqual(await client.$queryRaw`SELECT id, email FROM "User"`, [{ id: 'kept', email: 'kept@example.test' }]);

// ---------- ClickHouse ----------

const chSettings = {
    url: process.env.CLICKHOUSE_URL || 'http://localhost:8124',
    username: process.env.CLICKHOUSE_USER || 'default',
    password: process.env.CLICKHOUSE_PASSWORD,
};
const chAdmin = createClient(chSettings);
const chDatabases: string[] = [];

async function newClickHouseDatabase() {
    const db = name();
    await chAdmin.command({ query: `CREATE DATABASE ${db}` });
    chDatabases.push(db);
    return createClient({ ...chSettings, database: db });
}
const rows = async (ch: ReturnType<typeof createClient>, query: string) => (await ch.query({ query, format: 'JSONEachRow' })).json<Record<string, unknown>>();

after(async () => {
    for (const client of clients) await client.$disconnect();
    for (const db of databases) await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${db}" WITH (FORCE)`);
    await admin.$disconnect();
    for (const db of chDatabases) await chAdmin.command({ query: `DROP DATABASE IF EXISTS ${db}` });
    await chAdmin.close();
});

describe('Postgres migrations', () => {
    test('a new database gets every migration, and running again changes nothing', async () => {
        const { url, client } = await newDatabase();
        await migratePostgres({ databaseUrl: url, log: quiet });
        assert.deepEqual(await migrationsIn(client), [FIRST_MIGRATION]);
        assert.ok((await tablesIn(client)).includes('Invite'));
        await migratePostgres({ databaseUrl: url, log: quiet });
        assert.deepEqual(await migrationsIn(client), [FIRST_MIGRATION]);
    });

    test('a database made with db push before migrations is taken over, keeping its data', async () => {
        const { url, client } = await newDatabase();
        dbPush(url);
        await addUser(client);
        const messages: string[] = [];
        await migratePostgres({ databaseUrl: url, log: (m) => messages.push(m) });
        assert.ok(messages.some((m) => m.includes('made before migrations existed')));
        assert.deepEqual(await migrationsIn(client), [FIRST_MIGRATION]);
        await userKept(client);
    });

    test('an older db push install is caught up first, keeping its data', async () => {
        const { url, client } = await newDatabase();
        dbPush(url);
        await addUser(client);
        // As installed before password resets and invites
        await client.$executeRawUnsafe('DROP TABLE "Invite"');
        await client.$executeRawUnsafe('DROP TABLE "EmailToken"');
        await client.$executeRawUnsafe('ALTER TABLE "User" DROP COLUMN "emailVerifiedAt"');
        const messages: string[] = [];
        await migratePostgres({ databaseUrl: url, log: (m) => messages.push(m) });
        assert.ok(messages.some((m) => m.includes('behind the first migration')));
        assert.deepEqual(await migrationsIn(client), [FIRST_MIGRATION]);
        assert.ok((await tablesIn(client)).includes('Invite') && (await tablesIn(client)).includes('EmailToken'));
        await userKept(client);
    });

    test('an upgrade applies only the new migration and keeps the data', async () => {
        const { url, client } = await newDatabase();
        await migratePostgres({ databaseUrl: url, log: quiet });
        await addUser(client);

        // A copy of prisma/ with one more migration, as the next release would have
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tracelens-migrations-'));
        try {
            fs.cpSync(PRISMA_DIR, dir, { recursive: true });
            const next = path.join(dir, 'migrations', '29990101000000_add_nickname');
            fs.mkdirSync(next);
            fs.writeFileSync(path.join(next, 'migration.sql'), 'ALTER TABLE "User" ADD COLUMN "nickname" TEXT;\n');
            await migratePostgres({ databaseUrl: url, prismaDir: dir, log: quiet });
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
        assert.deepEqual(await migrationsIn(client), [FIRST_MIGRATION, '29990101000000_add_nickname']);
        await userKept(client);
        const [{ count }] = await client.$queryRaw<{ count: bigint }[]>`
            SELECT count(*) FROM information_schema.columns WHERE table_name = 'User' AND column_name = 'nickname'`;
        assert.equal(Number(count), 1);
    });
});

describe('ClickHouse migrations', () => {
    test('a new database gets the tables, and each migration runs once', async () => {
        const ch = await newClickHouseDatabase();
        try {
            assert.deepEqual(await migrateClickHouse(ch, MIGRATIONS, quiet), [1]);
            const tables = await rows(ch, "SELECT name, engine FROM system.tables WHERE database = currentDatabase() ORDER BY name");
            assert.deepEqual(tables, [
                { name: 'observations', engine: 'ReplacingMergeTree' },
                { name: 'schema_migrations', engine: 'MergeTree' },
                { name: 'traces', engine: 'ReplacingMergeTree' },
            ]);
            assert.deepEqual(await migrateClickHouse(ch, MIGRATIONS, quiet), []);
            assert.deepEqual(await rows(ch, 'SELECT version, name FROM schema_migrations'), [{ version: 1, name: MIGRATIONS[0].name }]);
        } finally {
            await ch.close();
        }
    });

    test('an install from before migrations keeps its rows, and a new migration runs once', async () => {
        const ch = await newClickHouseDatabase();
        try {
            // Tables as the oldest installs made them: MergeTree, no schema_migrations
            await ch.command({ query: `CREATE TABLE traces (${TABLES.traces.columns}) ENGINE = MergeTree ORDER BY (project_id, timestamp, trace_id)` });
            await ch.command({ query: `CREATE TABLE observations (${TABLES.observations.columns}) ENGINE = MergeTree ORDER BY (project_id, trace_id, start_time, span_id)` });
            await ch.command({
                query: `INSERT INTO traces (trace_id, project_id, name, input, output, metadata, tags)
                        SELECT toString(number), 'p1', 'chat', 'in', 'out', '{}', [] FROM numbers(100)`,
            });

            assert.deepEqual(await migrateClickHouse(ch, MIGRATIONS, quiet), [1]);
            assert.deepEqual(await rows(ch, "SELECT engine FROM system.tables WHERE database = currentDatabase() AND name = 'traces'"), [{ engine: 'ReplacingMergeTree' }]);
            assert.deepEqual(await rows(ch, 'SELECT count() AS n FROM traces'), [{ n: '100' }]);

            const next = [
                ...MIGRATIONS,
                {
                    version: 2,
                    name: 'Add a test column',
                    up: (c: typeof ch) => c.command({ query: `ALTER TABLE traces ADD COLUMN IF NOT EXISTS test_note String DEFAULT 'none'` }),
                },
            ];
            assert.deepEqual(await migrateClickHouse(ch, next, quiet), [2]);
            assert.deepEqual(await migrateClickHouse(ch, next, quiet), []);
            assert.deepEqual(await rows(ch, 'SELECT count() AS n, any(test_note) AS note FROM traces'), [{ n: '100', note: 'none' }]);
        } finally {
            await ch.close();
        }
    });
});
