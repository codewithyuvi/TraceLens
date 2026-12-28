// Starts extra ingest API servers next to the running one and checks that, sharing Redis, they
// enforce one rate limit together, and that a server whose Redis is down keeps working.
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import path from 'node:path';
import { after, describe, test } from 'node:test';
import { newAccount, newProject, useTestAccounts } from './helpers';

useTestAccounts();

const INGEST_DIR = path.join(__dirname, '..', '..', '..', 'ingest-api');
const TSX = path.join(__dirname, '..', '..', '..', '..', 'node_modules', 'tsx', 'dist', 'cli.mjs');
const servers: ChildProcess[] = [];

// Starts an ingest API on its own port with the given settings, and waits until it answers
async function startIngest(port: number, env: Record<string, string>) {
    const child = spawn(process.execPath, ['--env-file=../../.env', '--disable-warning=TimeoutNegativeWarning', TSX, 'src/index.ts'], {
        cwd: INGEST_DIR,
        // Settings given here win over the same ones in .env
        env: { ...process.env, ...env, INGEST_PORT: String(port) },
        stdio: ['ignore', 'pipe', 'pipe'],
    });
    servers.push(child);
    let output = '';
    child.stdout!.on('data', (d) => (output += d));
    child.stderr!.on('data', (d) => (output += d));

    const deadline = Date.now() + 30_000;
    for (;;) {
        const health = await fetch(`http://localhost:${port}/health`).catch(() => null);
        if (health?.ok) break;
        if (Date.now() > deadline) assert.fail(`The ingest API on port ${port} did not start:\n${output}`);
        await new Promise((resolve) => setTimeout(resolve, 300));
    }
    return {
        url: `http://localhost:${port}`,
        output: () => output,
        // A request that counts against the project's limit and changes nothing: 404 when allowed
        call: (key: string) => fetch(`http://localhost:${port}/v1/prompts/no-such-prompt`, { headers: { 'x-api-key': key } }),
    };
}

after(() => {
    for (const child of servers) child.kill();
});

describe('rate limits', { skip: !process.env.REDIS_URL && 'REDIS_URL is not set' }, () => {
    test('two ingest servers sharing Redis enforce one limit together', async () => {
        const settings = { INGEST_RATE_LIMIT: '6' };
        const [a, b] = await Promise.all([startIngest(4101, settings), startIngest(4102, settings)]);
        const health = await (await fetch(`${a.url}/health`)).json();
        assert.equal(health.redis, 'ok');

        const { key } = await newProject(await newAccount());
        // Six requests, three to each server: all within the one limit of 6
        for (let i = 0; i < 3; i++) {
            assert.equal((await a.call(key)).status, 404);
            assert.equal((await b.call(key)).status, 404);
        }
        // Counting separately, each server would allow 6. Together they have used the 6.
        for (const server of [a, b]) {
            const res = await server.call(key);
            assert.equal(res.status, 429);
            const retryAfter = Number(res.headers.get('retry-after'));
            assert.ok(retryAfter >= 1 && retryAfter <= 60, `Retry-After ${retryAfter}`);
        }
    });

    test('with Redis down, a server keeps answering, counts on its own, and warns', async () => {
        // Nothing listens on port 1, so Redis is unreachable from the start
        const c = await startIngest(4103, { INGEST_RATE_LIMIT: '2', REDIS_URL: 'redis://127.0.0.1:1' });
        const health = await (await fetch(`${c.url}/health`)).json();
        assert.equal(health.status, 'ok');
        assert.equal(health.redis, 'unreachable');

        const { key } = await newProject(await newAccount());
        assert.equal((await c.call(key)).status, 404);
        assert.equal((await c.call(key)).status, 404);
        assert.equal((await c.call(key)).status, 429);
        assert.match(c.output(), /Redis is unreachable .*: counting project rate limits in this process only/);
    });
});
