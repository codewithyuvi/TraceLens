// Checks that docker-compose.prod.yml gives a working TraceLens, on throwaway containers and data:
//
//   npm run docker:smoke-test
//
// Builds the images and starts everything with new random passwords, as on a fresh server, with
// Caddy serving HTTPS for localhost and the monitoring profile on. Checks that only Caddy can be
// reached and that the databases are on the private network. Then makes the first account with the
// invite command, creates a project, sends a trace over HTTPS and waits for the web app to show it.
// Stops ClickHouse for a moment and checks the errors reach an error tracker with their request
// ids, the worker's too. Checks that Prometheus has the apps' numbers and Grafana shows them, then
// stops the worker and waits for the alert. Removes the containers and their data at the end.
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';

const ROOT = path.join(__dirname, '..', '..');
const PROJECT = 'tracelens-smoke-test';
const SITE = 'https://localhost:13443';
const PLAIN = 'http://localhost:13080';
const envFile = path.join(os.tmpdir(), `tracelens-smoke-test-${process.pid}.env`);
const hex = (bytes: number) => crypto.randomBytes(bytes).toString('hex');

function run(command: string, args: string[]) {
    try {
        return execFileSync(command, args, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (err) {
        const e = err as { stdout?: string; stderr?: string };
        throw new Error(`${command} ${args.join(' ')} failed:\n${e.stdout ?? ''}${e.stderr ?? ''}`);
    }
}

const compose = (...args: string[]) =>
    run('docker', ['compose', '-f', path.join(ROOT, 'docker-compose.prod.yml'), '-p', PROJECT, '--env-file', envFile, '--profile', 'monitoring', ...args]);
const grafanaPassword = hex(12);

// A stand-in error tracker beside TraceLens, as Sentry or GlitchTip would be: it keeps the
// reports the Sentry SDKs send, and lists them at /reports
const TRACKER = `${PROJECT}-error-tracker`;
const TRACKER_CODE = `
const http = require('node:http'), zlib = require('node:zlib');
const reports = [];
http.createServer((req, res) => {
  if (req.method === 'GET') return res.end(JSON.stringify(reports));
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    let body = Buffer.concat(chunks);
    if (req.headers['content-encoding'] === 'gzip') body = zlib.gunzipSync(body);
    const lines = body.toString().split('\\n').filter(Boolean).map((l) => JSON.parse(l));
    for (let i = 1; i < lines.length; i += 2) if (lines[i].type === 'event') reports.push(lines[i + 1]);
    res.end('{}');
  });
}).listen(9876);`;
type Report = { tags?: Record<string, string>; contexts?: { details?: { message?: string }; requests?: { ids?: string[] } } };
const trackerReports = (): Report[] => JSON.parse(run('docker', ['exec', TRACKER, 'wget', '-qO-', 'http://127.0.0.1:9876/reports']));

// Caddy makes its own certificate authority for localhost. Requests trust only it, so they check
// the certificate as a browser would for a real domain.
let caddyAuthority: string | undefined;

function request(url: string, init: { method?: string; headers?: Record<string, string>; body?: string } = {}) {
    return new Promise<{ status: number; headers: http.IncomingHttpHeaders; text: string }>((resolve, reject) => {
        const send = url.startsWith('https:') ? https.request : http.request;
        const req = send(url, { method: init.method ?? 'GET', headers: init.headers, ca: caddyAuthority, agent: false }, (res) => {
            let text = '';
            res.setEncoding('utf8');
            res.on('data', (chunk) => (text += chunk));
            res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, text }));
        });
        req.on('error', reject);
        req.end(init.body);
    });
}

async function json(url: string, init: { method?: string; headers?: Record<string, string>; body?: string } = {}) {
    const res = await request(url, { ...init, headers: { 'Content-Type': 'application/json', ...init.headers } });
    let body: any = res.text;
    try {
        body = JSON.parse(res.text);
    } catch {
        // Not JSON
    }
    const session = (res.headers['set-cookie'] ?? []).find((c) => c.startsWith('tl_session='));
    return { status: res.status, body, session, cookie: session?.split(';')[0] };
}

// The services published on the server, from docker compose ps
function publishedServices() {
    const out = compose('ps', '--format', 'json').trim();
    const rows: { Service: string; Publishers?: { PublishedPort: number }[] }[] = out.startsWith('[') ? JSON.parse(out) : out.split('\n').filter(Boolean).map((line) => JSON.parse(line));
    return rows.filter((row) => (row.Publishers ?? []).some((p) => p.PublishedPort > 0)).map((row) => row.Service);
}

async function readCaddyAuthority() {
    for (let i = 0; i < 30; i++) {
        try {
            return compose('exec', '-T', 'caddy', 'cat', '/data/caddy/pki/authorities/local/root.crt');
        } catch {
            await new Promise((r) => setTimeout(r, 1000));
        }
    }
    throw new Error("Caddy's certificate authority did not appear");
}

// Asks Prometheus, inside the private network
function prometheus(query: string): { metric: Record<string, string>; value: [number, string] }[] {
    const out = compose('exec', '-T', 'prometheus', 'wget', '-qO-', `http://127.0.0.1:9090/api/v1/query?query=${encodeURIComponent(query)}`);
    return JSON.parse(out).data.result;
}

async function waitFor(seconds: number, ready: () => boolean | Promise<boolean>) {
    for (const end = Date.now() + seconds * 1000; Date.now() < end; ) {
        if (await ready()) return true;
        await new Promise((r) => setTimeout(r, 5000));
    }
    return ready();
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
            'TRACELENS_DOMAIN=localhost',
            `APP_URL=${SITE}`,
            'TRACELENS_HTTP_PORT=13080',
            'TRACELENS_HTTPS_PORT=13443',
            `GRAFANA_ADMIN_PASSWORD=${grafanaPassword}`,
            // Reachable on the edge network; the worker reaches it through the ingest API
            'SENTRY_DSN=http://smoketest@error-tracker:9876/1',
            'SENTRY_ENVIRONMENT=smoke-test',
        ].join('\n') + '\n'
    );

    console.log('Building the images and starting everything, as on a fresh server...');
    const started = Date.now();
    compose('up', '-d', '--build', '--wait', '--wait-timeout', '420');
    console.log(`Every service is healthy after ${Math.round((Date.now() - started) / 1000)} s\n`);
    run('docker', ['run', '-d', '--name', TRACKER, '--network', `${PROJECT}_edge`, '--network-alias', 'error-tracker', 'node:24-alpine', 'node', '-e', TRACKER_CODE]);

    check(compose('ps', '-a', 'migrate', '--format', '{{.State}} {{.ExitCode}}').trim() === 'exited 0', 'the migrations ran and finished');

    caddyAuthority = await readCaddyAuthority();
    check((await json(`${SITE}/api/health`)).body.status === 'ok', 'the web app answers over HTTPS, with a valid certificate');
    const plain = await request(`${PLAIN}/dashboard`);
    check(plain.status === 308 && plain.headers.location?.startsWith('https://localhost'), 'plain HTTP is sent to HTTPS');

    const published = publishedServices();
    check(published.length === 1 && published[0] === 'caddy', `only Caddy can be reached from outside (published: ${published.join(', ')})`);
    const isPrivate = run('docker', ['network', 'inspect', `${PROJECT}_private`, '--format', '{{.Internal}}']).trim() === 'true';
    const onEdge = run('docker', ['network', 'inspect', `${PROJECT}_edge`, '--format', '{{range .Containers}}{{.Name}} {{end}}']);
    const exposed = ['postgres', 'clickhouse', 'kafka', 'redis', 'worker', 'prometheus'].filter((name) => onEdge.includes(`${PROJECT}-${name}-`));
    check(isPrivate && exposed.length === 0, `the databases, Kafka, Redis and Prometheus are on the private network only${exposed.length ? ` (also on edge: ${exposed.join(', ')})` : ''}`);

    const stranger = await json(`${SITE}/api/auth/signup`, { method: 'POST', body: JSON.stringify({ email: 'stranger@example.test', password: hex(8) }) });
    check(stranger.status === 403, 'sign-up is closed to strangers');

    const invite = compose('exec', '-T', 'web', 'node', 'apps/web/scripts/invite.js', 'owner@example.test');
    const token = invite.match(/invite=([A-Za-z0-9_-]+)/)?.[1];
    check(token, 'the invite command made a link for the first account');

    const signup = await json(`${SITE}/api/auth/signup`, {
        method: 'POST',
        body: JSON.stringify({ email: 'owner@example.test', password: hex(8), invite: token }),
    });
    check(signup.status === 201 && signup.cookie, 'the first account signed up with it');
    check(/;\s*Secure/i.test(signup.session!) && /;\s*HttpOnly/i.test(signup.session!), 'the sign-in cookie is Secure and HttpOnly');
    const asOwner = { cookie: signup.cookie! };

    const project = await json(`${SITE}/api/projects`, { method: 'POST', headers: asOwner, body: JSON.stringify({ name: 'Smoke test' }) });
    check(project.status === 201 && project.body.key, 'a project and API key were created');

    const traceId = crypto.randomUUID();
    const sent = await json(`${SITE}/v1/traces`, {
        method: 'POST',
        headers: { 'x-api-key': project.body.key },
        body: JSON.stringify({ events: [{ kind: 'trace', data: { traceId, name: 'smoke-test', input: 'question', output: 'answer', timestamp: new Date().toISOString() } }] }),
    });
    check(sent.status === 202, 'the ingest API accepted a trace over HTTPS, on the same domain');

    let shown = false;
    for (let i = 0; i < 60 && !shown; i++) {
        const traces = await json(`${SITE}/api/traces?project=${project.body.project.id}`, { headers: asOwner });
        shown = traces.body.traces?.some((t: { trace_id: string }) => t.trace_id === traceId);
        if (!shown) await new Promise((r) => setTimeout(r, 1000));
    }
    check(shown, 'the trace went through Kafka and the worker, and the web app shows it');

    // Logs and error reports (docs/logs.md)
    const given = await request(`${SITE}/api/health`, { headers: { 'X-Request-Id': 'chosen-by-the-client' } });
    const caddyId = String(given.headers['x-request-id'] ?? '');
    check(/^[0-9a-f-]{36}$/.test(caddyId), 'each request gets an id from Caddy, not one the client chose');
    const ingestLogs = compose('logs', '--no-log-prefix', 'ingest-api').split('\n').filter((l) => l.startsWith('{'));
    const jsonLine = ingestLogs.map((l) => JSON.parse(l)).find((e) => e.service === 'ingest-api' && e.level && e.time && e.msg);
    check(jsonLine, 'the apps log JSON lines with the time, level and app');

    // ClickHouse goes away: the dashboard's query fails, and so does the worker's insert
    compose('stop', 'clickhouse');
    const failedPage = await request(`${SITE}/api/traces?project=${project.body.project.id}`, { headers: asOwner });
    const pageId = String(failedPage.headers['x-request-id'] ?? '');
    const lost = await request(`${SITE}/v1/traces`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-api-key': project.body.key },
        body: JSON.stringify({ events: [{ kind: 'trace', data: { traceId: crypto.randomUUID(), name: 'while-clickhouse-is-down', timestamp: new Date().toISOString() } }] }),
    });
    const lostId = String(lost.headers['x-request-id'] ?? '');
    check(failedPage.status === 500 && lost.status === 202, 'with ClickHouse stopped, the trace list fails and a new trace is still queued');
    let fromWeb: Report | undefined;
    let fromWorker: Report | undefined;
    await waitFor(90, () => {
        const reports = trackerReports();
        fromWeb = reports.find((r) => r.tags?.service === 'web' && r.tags?.request_id === pageId);
        fromWorker = reports.find((r) => r.tags?.service === 'worker' && r.contexts?.requests?.ids?.includes(lostId));
        return !!fromWeb && !!fromWorker;
    });
    check(fromWeb, "the web app's error reached the tracker with its request id");
    check(fromWorker, "the worker's dead-lettered event reached the tracker through the ingest API, with the id of the request that sent it");
    compose('start', 'clickhouse');
    const healthy = (service: string) => compose('ps', service, '--format', '{{.Health}}').trim() === 'healthy';
    check(await waitFor(120, () => healthy('clickhouse') && healthy('worker')), 'once ClickHouse is back, the worker is healthy again');

    // Monitoring (docs/monitoring.md)
    check((await request(`${SITE}/api/metrics`)).status === 404, "the web app's numbers are not served to the internet");
    const allUp = await waitFor(60, () => {
        const up = prometheus('up == 1').map((r) => r.metric.job);
        return ['ingest-api', 'worker', 'web'].every((job) => up.includes(job));
    });
    check(allUp, 'Prometheus reads the ingest API, the worker and the web app');
    const counted = await waitFor(60, () => {
        const total = (query: string) => prometheus(query).reduce((sum, r) => sum + Number(r.value[1]), 0);
        return total('tracelens_worker_events_saved_total{table="traces"}') >= 1 && total('tracelens_ingest_requests_total{route="/v1/traces",status="202"}') >= 1;
    });
    check(counted, 'it counted the trace: accepted by the ingest API and saved by the worker');

    const asAdmin = { Authorization: `Basic ${Buffer.from(`admin:${grafanaPassword}`).toString('base64')}` };
    check((await request(`${SITE}/grafana/api/dashboards/uid/tracelens`)).status === 401, 'Grafana is served at /grafana/, and asks for a login');
    const dashboard = await json(`${SITE}/grafana/api/dashboards/uid/tracelens`, { headers: asAdmin });
    check(dashboard.status === 200 && dashboard.body.dashboard?.title === 'TraceLens', 'Grafana has the TraceLens dashboard');
    const viaGrafana = await json(`${SITE}/grafana/api/datasources/proxy/uid/prometheus/api/v1/query?query=${encodeURIComponent('sum(tracelens_worker_consumer_reading)')}`, { headers: asAdmin });
    check(viaGrafana.body.data?.result?.[0]?.value?.[1] === '1', "Grafana reads Prometheus, and sees the worker reading from Kafka");

    // The issue's "done when": an alert fires when the worker is stopped
    compose('stop', 'worker');
    const stoppedAt = Date.now();
    const fired = await waitFor(240, () => prometheus('ALERTS{alertname="TraceLensWorkerDown",alertstate="firing"}').length > 0);
    check(fired, `the TraceLensWorkerDown alert fired ${Math.round((Date.now() - stoppedAt) / 1000)} s after the worker stopped`);
    const received = await waitFor(60, () => {
        const alerts = JSON.parse(compose('exec', '-T', 'alertmanager', 'wget', '-qO-', 'http://127.0.0.1:9093/api/v2/alerts'));
        return alerts.some((a: { labels: { alertname: string } }) => a.labels.alertname === 'TraceLensWorkerDown');
    });
    check(received, 'Alertmanager has the alert, to send by email or Slack');

    console.log('\nPASSED: docker-compose.prod.yml gives a working TraceLens.');
}

main()
    .catch((err) => {
        console.error(`\nFAILED: ${err instanceof Error ? err.message : err}`);
        try {
            console.error(compose('logs', '--tail', '30', 'migrate', 'worker', 'ingest-api', 'web', 'caddy', 'prometheus', 'alertmanager', 'grafana'));
        } catch {
            // Nothing to show
        }
        process.exitCode = 1;
    })
    .finally(() => {
        console.log('Removing the containers and their data...');
        try {
            run('docker', ['rm', '-f', TRACKER]);
        } catch {
            // It may not have started
        }
        try {
            compose('down', '--volumes', '--remove-orphans');
        } catch (err) {
            console.error(err instanceof Error ? err.message : err);
        }
        fs.rmSync(envFile, { force: true });
    });
