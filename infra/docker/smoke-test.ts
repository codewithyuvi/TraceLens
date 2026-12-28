// Checks that docker-compose.prod.yml gives a working TraceLens, on throwaway containers and data:
//
//   npm run docker:smoke-test
//
// Builds the images and starts everything with new random passwords, as on a fresh server. Then
// makes the first account with the invite command, creates a project, sends a trace to the ingest
// API and waits for the web app to show it. Removes the containers and their data at the end.
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ROOT = path.join(__dirname, '..', '..');
const PROJECT = 'tracelens-smoke-test';
const WEB = 'http://localhost:13000';
const INGEST = 'http://localhost:14000';
const envFile = path.join(os.tmpdir(), `tracelens-smoke-test-${process.pid}.env`);
const hex = (bytes: number) => crypto.randomBytes(bytes).toString('hex');

function compose(...args: string[]) {
    try {
        return execFileSync('docker', ['compose', '-f', path.join(ROOT, 'docker-compose.prod.yml'), '-p', PROJECT, '--env-file', envFile, ...args], {
            cwd: ROOT,
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'pipe'],
        });
    } catch (err) {
        const e = err as { stdout?: string; stderr?: string };
        throw new Error(`docker compose ${args.join(' ')} failed:\n${e.stdout ?? ''}${e.stderr ?? ''}`);
    }
}

async function json(url: string, init: RequestInit = {}) {
    const res = await fetch(url, { ...init, headers: { 'Content-Type': 'application/json', ...init.headers } });
    const text = await res.text();
    let body: any = text;
    try {
        body = JSON.parse(text);
    } catch {
        // Not JSON
    }
    return { status: res.status, body, cookie: res.headers.getSetCookie().find((c) => c.startsWith('tl_session='))?.split(';')[0] };
}

function check(ok: unknown, what: string) {
    if (!ok) throw new Error(what);
    console.log(`  ok  ${what}`);
}

async function main() {
    fs.writeFileSync(
        envFile,
        [
            `POSTGRES_PASSWORD=${hex(16)}`,
            `CLICKHOUSE_PASSWORD=${hex(16)}`,
            `ENCRYPTION_KEY=${hex(32)}`,
            `APP_URL=${WEB}`,
            'TRACELENS_WEB_PORT=13000',
            'TRACELENS_INGEST_PORT=14000',
        ].join('\n') + '\n'
    );

    console.log('Building the images and starting everything, as on a fresh server...');
    const started = Date.now();
    compose('up', '-d', '--build', '--wait', '--wait-timeout', '420');
    console.log(`Every service is healthy after ${Math.round((Date.now() - started) / 1000)} s\n`);

    check((await json(`${WEB}/api/health`)).body.status === 'ok', 'the web app is healthy');
    check((await json(`${INGEST}/health`)).body.status === 'ok', 'the ingest API is healthy');
    check(compose('ps', '-a', 'migrate', '--format', '{{.State}} {{.ExitCode}}').trim() === 'exited 0', 'the migrations ran and finished');

    const stranger = await json(`${WEB}/api/auth/signup`, { method: 'POST', body: JSON.stringify({ email: 'stranger@example.test', password: hex(8) }) });
    check(stranger.status === 403, 'sign-up is closed to strangers');

    const invite = compose('exec', '-T', 'web', 'node', 'apps/web/scripts/invite.js', 'owner@example.test');
    const token = invite.match(/invite=([A-Za-z0-9_-]+)/)?.[1];
    check(token, 'the invite command made a link for the first account');

    const signup = await json(`${WEB}/api/auth/signup`, {
        method: 'POST',
        body: JSON.stringify({ email: 'owner@example.test', password: hex(8), invite: token }),
    });
    check(signup.status === 201 && signup.cookie, 'the first account signed up with it');
    const asOwner = { cookie: signup.cookie! };

    const project = await json(`${WEB}/api/projects`, { method: 'POST', headers: asOwner, body: JSON.stringify({ name: 'Smoke test' }) });
    check(project.status === 201 && project.body.key, 'a project and API key were created');

    const traceId = crypto.randomUUID();
    const sent = await json(`${INGEST}/v1/traces`, {
        method: 'POST',
        headers: { 'x-api-key': project.body.key },
        body: JSON.stringify({ events: [{ kind: 'trace', data: { traceId, name: 'smoke-test', input: 'question', output: 'answer', timestamp: new Date().toISOString() } }] }),
    });
    check(sent.status === 202, 'the ingest API accepted a trace');

    let shown = false;
    for (let i = 0; i < 60 && !shown; i++) {
        const traces = await json(`${WEB}/api/traces?project=${project.body.project.id}`, { headers: asOwner });
        shown = traces.body.traces?.some((t: { trace_id: string }) => t.trace_id === traceId);
        if (!shown) await new Promise((r) => setTimeout(r, 1000));
    }
    check(shown, 'the trace went through Kafka and the worker, and the web app shows it');

    console.log('\nPASSED: docker-compose.prod.yml gives a working TraceLens.');
}

main()
    .catch((err) => {
        console.error(`\nFAILED: ${err instanceof Error ? err.message : err}`);
        try {
            console.error(compose('logs', '--tail', '30', 'migrate', 'worker', 'ingest-api', 'web'));
        } catch {
            // Nothing to show
        }
        process.exitCode = 1;
    })
    .finally(() => {
        console.log('Removing the containers and their data...');
        try {
            compose('down', '--volumes', '--remove-orphans');
        } catch (err) {
            console.error(err instanceof Error ? err.message : err);
        }
        fs.rmSync(envFile, { force: true });
    });
