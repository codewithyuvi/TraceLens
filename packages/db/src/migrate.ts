import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { PrismaClient } from '@prisma/client';

// Brings a Postgres database up to date with prisma/migrations, keeping its data.
//
// Databases made before migrations existed were created with `prisma db push`, so Prisma has no
// record of what was applied. Such a database is first checked against the first migration,
// caught up to it the old way if it is behind (adding what is missing; anything that would lose
// data stops it instead), and marked as having it. Then the newer migrations run as usual.

export const FIRST_MIGRATION = '20261228000000_init';
// In the Docker image the migrations sit beside the bundled code, so the image says where
const PRISMA_DIR = process.env.TRACELENS_PRISMA_DIR || path.resolve(__dirname, '../prisma');
const PRISMA_CLI = require.resolve('prisma/build/index.js');

interface Options {
    databaseUrl?: string;
    // A folder with schema.prisma, migrations/ and baseline/, for tests
    prismaDir?: string;
    log?: (message: string) => void;
}

function prisma(args: string[], databaseUrl: string, quiet = false) {
    // The URL goes in the environment, not the command line, where other users of the computer could see it
    return spawnSync(process.execPath, [PRISMA_CLI, ...args], {
        env: { ...process.env, DATABASE_URL: databaseUrl, PRISMA_HIDE_UPDATE_MESSAGE: '1' },
        encoding: 'utf8',
        stdio: quiet ? 'pipe' : ['ignore', 'inherit', 'inherit'],
    });
}

function mustSucceed(result: ReturnType<typeof prisma>, what: string) {
    if (result.status !== 0) {
        throw new Error(`${what} failed${result.stdout || result.stderr ? `:\n${result.stdout ?? ''}${result.stderr ?? ''}` : ''}`);
    }
}

// Whether Prisma's record of migrations exists, and whether TraceLens's tables do
async function inspect(databaseUrl: string) {
    const client = new PrismaClient({ datasourceUrl: databaseUrl });
    try {
        const [row] = await client.$queryRaw<{ migrations: string | null; users: string | null }[]>`
            SELECT to_regclass('"_prisma_migrations"')::text AS migrations, to_regclass('"User"')::text AS users`;
        return { recorded: row.migrations !== null, hasTables: row.users !== null };
    } finally {
        await client.$disconnect();
    }
}

export async function migratePostgres(options: Options = {}) {
    const databaseUrl = options.databaseUrl ?? process.env.DATABASE_URL;
    if (!databaseUrl) throw new Error('DATABASE_URL is not set');
    const dir = options.prismaDir ?? PRISMA_DIR;
    const schema = path.join(dir, 'schema.prisma');
    const baseline = path.join(dir, 'baseline', 'schema.prisma');
    const log = options.log ?? console.log;
    const quiet = Boolean(options.log);

    const { recorded, hasTables } = await inspect(databaseUrl);
    if (!recorded && hasTables) {
        log('[db] This database was made before migrations existed. Checking it against the first migration...');
        const diff = prisma(['migrate', 'diff', '--from-schema-datasource', schema, '--to-schema-datamodel', baseline, '--exit-code'], databaseUrl, true);
        if (diff.status === 2) {
            log('[db] It is behind the first migration, so the missing tables and columns are added first.');
            // Without --accept-data-loss this refuses any change that would delete data
            mustSucceed(prisma(['db', 'push', '--schema', baseline, '--skip-generate'], databaseUrl, true), 'Catching up to the first migration');
        } else {
            mustSucceed(diff, 'Comparing the database with the first migration');
        }
        mustSucceed(prisma(['migrate', 'resolve', '--applied', FIRST_MIGRATION, '--schema', schema], databaseUrl, true), 'Recording the first migration');
        log('[db] Recorded the first migration as applied.');
    }
    mustSucceed(prisma(['migrate', 'deploy', '--schema', schema], databaseUrl, quiet), 'Applying migrations');
}
