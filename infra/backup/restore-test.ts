// Checks that a backup can be restored into a fresh setup with nothing lost:
//
//   npm run backup:restore-test
//
// It starts its own Postgres, ClickHouse and SeaweedFS (standing in for S3), fills the databases
// with sample data, backs them up, deletes the databases' disks, starts them empty, restores,
// and checks every table holds exactly what it held before. Your normal databases are not used.
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { createClient } from '@clickhouse/client';
import { migratePostgres } from '../../packages/db/src/migrate';
import { migrateClickHouse } from '../../apps/worker/src/migrate';

const FILE = path.join(__dirname, 'docker-compose.test.yml');

function compose(...args: string[]) {
    return execFileSync('docker', ['compose', '-f', FILE, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

// Runs the backup tool; returns its output, or throws with it
function tool(...args: string[]) {
    try {
        return compose('run', '--rm', '-T', 'backup', ...args);
    } catch (err) {
        const e = err as { stdout?: string; stderr?: string };
        throw new Error(`backup ${args.join(' ')} failed:\n${e.stdout ?? ''}${e.stderr ?? ''}`);
    }
}

const psql = (sql: string) => compose('exec', '-T', 'postgres', 'psql', '-U', 'postgres', '-d', 'llm_obs', '-At', '-c', sql).trim();
const ch = (sql: string) =>
    compose('exec', '-T', 'clickhouse', 'clickhouse-client', '--password', 'backup-test-clickhouse', '-q', sql).trim();

// A count and a hash of every row of every table, so any difference shows
function fingerprint() {
    const result: Record<string, string> = {};
    for (const table of psql("SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY 1").split('\n').filter(Boolean)) {
        result[`postgres ${table}`] = psql(
            `SELECT count(*) || ' rows, ' || coalesce(md5(string_agg(t::text, '|' ORDER BY t::text)), '-') FROM "${table}" t`
        );
    }
    for (const line of ch("SELECT name, engine FROM system.tables WHERE database = 'llm_obs' ORDER BY name").split('\n').filter(Boolean)) {
        const [table, engine] = line.split('\t');
        result[`clickhouse ${table}`] = `${engine}, ${ch(`SELECT count(), sum(cityHash64(formatRow('TabSeparated', *))) FROM llm_obs.${table}`).replace('\t', ' rows, ')}`;
    }
    return result;
}

async function seed() {
    // Both databases get TraceLens's real tables from its migrations, whose records are backed up too
    await migratePostgres({ databaseUrl: 'postgresql://postgres:backup-test-postgres@127.0.0.1:15433/llm_obs', log: () => {} });
    const clickhouse = createClient({ url: 'http://127.0.0.1:18124', database: 'llm_obs', password: 'backup-test-clickhouse' });
    await migrateClickHouse(clickhouse, undefined, () => {});
    await clickhouse.close();

    // Postgres: a user, project, key, prompts and a dataset
    psql(`
        INSERT INTO "User" (id, email, "passwordHash") VALUES ('u1', 'backup-test@example.test', 'not-a-real-hash');
        INSERT INTO "Project" (id, name, "userId", "updatedAt", "retentionDays") VALUES ('p1', 'Backup test', 'u1', now(), 30);
        INSERT INTO "ApiKey" (id, "keyHash", preview, name, "projectId") VALUES ('k1', 'hash-1', 'tl_test...0001', 'Main key', 'p1');
        INSERT INTO "PromptVersion" (id, "projectId", name, version, template, "isActive")
            SELECT 'pv' || g, 'p1', 'support-reply', g, 'Answer {{question}} politely, version ' || g, g = 50 FROM generate_series(1, 50) g;
        INSERT INTO "GoldenDataset" (id, "projectId", name) VALUES ('d1', 'p1', 'Support questions');
        INSERT INTO "GoldenDatasetItem" (id, "datasetId", input, "expectedOutput")
            SELECT 'i' || g, 'd1', 'Question ' || g, 'Answer ' || g FROM generate_series(1, 200) g;
    `);
    // ClickHouse gets 5,000 traces with 20,000 steps, spread over several months
    ch(`INSERT INTO llm_obs.traces (trace_id, project_id, name, input, output, metadata, tags, timestamp)
        SELECT toString(number), 'p1', 'chat', concat('Question ', toString(number)), 'An answer', '{"plan":"pro"}', ['support'],
               toDateTime64('2026-01-01 00:00:00', 3, 'UTC') + number * 3600 FROM numbers(5000)`);
    ch(`INSERT INTO llm_obs.observations (span_id, trace_id, project_id, type, name, model, input, output, metadata,
               prompt_tokens, completion_tokens, total_tokens, start_time, end_time, latency_ms)
        SELECT concat('s', toString(number)), toString(number % 5000), 'p1', 'generation', 'openai.chat', 'gpt-4o-mini', 'in', 'out', '{}',
               10, 20, 30, toDateTime64('2026-01-01 00:00:00', 3, 'UTC') + number * 900,
               toDateTime64('2026-01-01 00:00:01', 3, 'UTC') + number * 900, 1000 FROM numbers(20000)`);
}

async function main() {
    console.log('Starting Postgres, ClickHouse and S3 storage, and building the backup tool...');
    compose('build', 'backup');
    compose('up', '-d', '--wait', 'postgres', 'clickhouse', 's3');

    await seed();
    const before = fingerprint();
    for (const [table, value] of Object.entries(before)) console.log(`  ${table}: ${value}`);

    tool('rclone', 'mkdir', 'store:tracelens-backups');
    // A backup from long ago, which the next backup must delete as older than 14 days
    tool('rclone', 'touch', 'store:tracelens-backups/tracelens/20000101T000000Z/COMPLETE');

    console.log('\nBacking up...');
    process.stdout.write(tool('backup'));
    const backups = tool('list').trim().split('\n');
    console.log(`Backups kept: ${backups.join(', ')}`);
    if (backups.length !== 1 || backups[0].startsWith('2000')) throw new Error('The old backup was not deleted, or the new one is missing');

    console.log('\nDeleting the databases and starting them empty, as on a new server...');
    compose('rm', '--stop', '--force', '--volumes', 'postgres', 'clickhouse');
    compose('up', '-d', '--wait', 'postgres', 'clickhouse');
    const tables = psql("SELECT count(*) FROM pg_tables WHERE schemaname = 'public'");
    const chTables = ch("SELECT count() FROM system.tables WHERE database = 'llm_obs'");
    console.log(`Postgres tables: ${tables}. ClickHouse tables: ${chTables}`);
    if (tables !== '0' || chTables !== '0') throw new Error('The databases were not empty');

    let refused = false;
    try {
        tool('restore', 'latest');
    } catch {
        refused = true;
    }
    if (!refused) throw new Error('A restore without --yes went ahead');
    console.log('A restore without --yes was refused');

    console.log('\nRestoring...');
    process.stdout.write(tool('restore', 'latest', '--yes'));

    const after = fingerprint();
    let differences = 0;
    for (const table of new Set([...Object.keys(before), ...Object.keys(after)])) {
        const same = before[table] === after[table];
        if (!same) differences++;
        console.log(`  ${same ? 'same' : 'DIFFERENT'}  ${table}: ${after[table] ?? 'missing'}`);
    }
    if (differences > 0) throw new Error(`${differences} tables differ after the restore`);

    console.log('\nPASSED: a backup restored into a fresh setup holds every row it held before.');
}

main()
    .catch((err) => {
        console.error(`\nFAILED: ${err instanceof Error ? err.message : err}`);
        process.exitCode = 1;
    })
    .finally(() => {
        if (process.env.KEEP_BACKUP_TEST) return;
        compose('--profile', 'tools', 'down', '--volumes', '--remove-orphans');
    });
