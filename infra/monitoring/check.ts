// Checks the monitoring settings, with the same Prometheus and Alertmanager images as
// docker-compose.prod.yml:
//
//   npm run monitoring:check
//
// - Prometheus's settings and alert rules are valid
// - the alert rules pass their tests in alerts.test.yml: each alert fires when it should, and
//   stays quiet when it should
// - Alertmanager's settings, written from the ALERT_ values, are valid with email, Slack or neither
// - the alert rules and the Grafana dashboard read only numbers the apps record
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.join(__dirname, '..', '..');
const DIR = path.join(ROOT, 'infra', 'monitoring');
const compose = fs.readFileSync(path.join(ROOT, 'docker-compose.prod.yml'), 'utf8');
const image = (name: string) => compose.match(new RegExp(`image: (${name}:\\S+)`))![1];

function docker(args: string[]) {
    try {
        return execFileSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (err) {
        const e = err as { stdout?: string; stderr?: string };
        throw new Error(`docker ${args.join(' ')} failed:\n${e.stdout ?? ''}${e.stderr ?? ''}`);
    }
}

function check(what: string, run: () => string | void) {
    const out = run();
    console.log(`  ok  ${what}`);
    if (out && process.env.VERBOSE) console.log(out);
}

const promtool = (...args: string[]) =>
    docker(['run', '--rm', '-v', `${DIR}:/etc/prometheus:ro`, '-w', '/etc/prometheus', '--entrypoint', 'promtool', image('prom/prometheus'), ...args]);

function alertmanagerWith(env: Record<string, string>) {
    const vars = Object.entries(env).flatMap(([k, v]) => ['-e', `${k}=${v}`]);
    const out = docker(['run', '--rm', ...vars, '-v', `${path.join(DIR, 'alertmanager.sh')}:/start.sh:ro`, '--entrypoint', '/bin/sh', image('prom/alertmanager'), '/start.sh', 'check']);
    if (!/SUCCESS/.test(out)) throw new Error(out);
    return out;
}

// Metric names the apps make, read from their source
function recordedMetrics() {
    const names = new Set<string>();
    for (const file of ['apps/worker/src/metrics.ts', 'apps/ingest-api/src/metrics.ts', 'apps/web/src/lib/metrics.ts']) {
        for (const [, name] of fs.readFileSync(path.join(ROOT, file), 'utf8').matchAll(/name: '(tracelens_[a-z_]+)'/g)) names.add(name);
    }
    return names;
}

// Metric names in the alert rules and the dashboard's queries
function usedMetrics() {
    const dashboard = JSON.parse(fs.readFileSync(path.join(DIR, 'grafana', 'dashboards', 'tracelens.json'), 'utf8'));
    const queries = dashboard.panels.flatMap((panel: { targets?: { expr: string }[] }) => (panel.targets ?? []).map((t) => t.expr));
    const rules = [...fs.readFileSync(path.join(DIR, 'alerts.yml'), 'utf8').matchAll(/^\s+expr: (.*(?:\n\s{12,}.*)*)/gm)].map((m) => m[1]);
    const used = new Set<string>();
    for (const expr of [...queries, ...rules]) {
        for (const [name] of expr.matchAll(/\btracelens_[a-z_]+/g)) used.add(name.replace(/_(bucket|count|sum)$/, ''));
    }
    if (used.size < 10) throw new Error(`Found only ${used.size} metric names in the rules and dashboard`);
    return used;
}

console.log('Checking the monitoring settings...');
check("Prometheus's settings and alert rules are valid", () => promtool('check', 'config', 'prometheus.yml'));
check('the alert rules pass their tests (alerts.test.yml)', () => promtool('test', 'rules', 'alerts.test.yml'));
check('Alertmanager starts with no ALERT_ settings', () => alertmanagerWith({}));
check('Alertmanager sends email through SMTP_URL, with a login', () =>
    alertmanagerWith({ ALERT_EMAIL: 'ops@example.test', SMTP_URL: 'smtp://alerts%40example.test:p%40ss%27word@smtp.example.test:587', EMAIL_FROM: 'TraceLens <alerts@example.test>' }));
check('Alertmanager sends email through an SMTP relay with no login', () => alertmanagerWith({ ALERT_EMAIL: 'ops@example.test', SMTP_URL: 'smtp://mail.internal' }));
check('Alertmanager sends to Slack and email together', () =>
    alertmanagerWith({ ALERT_EMAIL: 'ops@example.test', SMTP_URL: 'smtps://user:secret@smtp.example.test', ALERT_SLACK_WEBHOOK_URL: 'https://hooks.slack.com/services/T000/B000/XXXX' }));
check('the alert rules and the dashboard read only numbers the apps record', () => {
    const recorded = recordedMetrics();
    const missing = [...usedMetrics()].filter((name) => !recorded.has(name));
    if (missing.length) throw new Error(`These numbers are read, but no app records them: ${missing.join(', ')}`);
});
console.log('PASSED: the monitoring settings are valid.');
