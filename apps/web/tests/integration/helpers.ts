// Shared by the integration tests. They call the running web app and ingest API, and
// work only with throwaway accounts (test-...@example.test), deleted afterwards.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { after, before } from 'node:test';
import { createClient } from '@clickhouse/client';
import { prisma } from '@llm-obs/db';

export const WEB = (process.env.TEST_WEB_URL || 'http://localhost:3002').replace(/\/$/, '');
// Mailpit catches the emails the web app sends (see docker-compose.yml)
export const MAILPIT = (process.env.TEST_MAILPIT_URL || 'http://localhost:8025').replace(/\/$/, '');
export const INGEST = (process.env.TEST_INGEST_URL || 'http://localhost:4000').replace(/\/$/, '');

export const clickhouse = createClient({
    url: process.env.CLICKHOUSE_URL || 'http://localhost:8124',
    database: process.env.CLICKHOUSE_DATABASE || 'llm_obs',
    username: process.env.CLICKHOUSE_USER || 'default',
    password: process.env.CLICKHOUSE_PASSWORD,
});

const TEST_EMAIL = /^test-[0-9a-f]+@example\.test$/;
const created: string[] = [];

export interface Account {
    id: string;
    email: string;
    password: string;
    // Calls the web app as this user. Returns the status and the JSON answer.
    call: (method: string, path: string, body?: unknown) => Promise<{ status: number; body: any }>;
}

async function deleteAccounts(where: object) {
    const users = await prisma.user.findMany({ where, select: { id: true, email: true, projects: { select: { id: true } } } });
    for (const user of users) {
        assert.match(user.email, TEST_EMAIL); // Never anyone else's account
        mailedTo.add(user.email);
        const projects = user.projects.map((p) => p.id);
        if (projects.length > 0) {
            for (const table of ['observations', 'traces']) {
                await clickhouse.command({
                    query: `DELETE FROM ${table} WHERE project_id IN {projects:Array(String)}`,
                    query_params: { projects },
                });
            }
        }
        await prisma.user.delete({ where: { id: user.id } });
    }
}

// Call once at the top of each test file
export function useTestAccounts() {
    before(async () => {
        const health = await fetch(`${INGEST}/health`).catch(() => null);
        const web = await fetch(`${WEB}/login`).catch(() => null);
        assert.ok(
            health?.ok && web?.ok,
            `Start the app first (npm run infra:up, then the ingest API, worker and web app). Tried ${WEB} and ${INGEST}.`
        );
        // Accounts left by a run that crashed
        await deleteAccounts({ email: { startsWith: 'test-', endsWith: '@example.test' }, createdAt: { lt: new Date(Date.now() - 3600_000) } });
    });
    after(async () => {
        await deleteAccounts({ id: { in: created } });
        // Invites to test addresses, including ones nobody used
        await prisma.invite.deleteMany({ where: { email: { startsWith: 'test-', endsWith: '@example.test' } } });
        await deleteEmails();
        await prisma.$disconnect();
        await clickhouse.close();
    });
}

export const randomEmail = () => `test-${crypto.randomBytes(8).toString('hex')}@example.test`;

// Calls a web app, keeping its session cookie between calls. Another server can be given.
export function client(base = WEB) {
    let cookie = '';
    return async (method: string, path: string, body?: unknown) => {
        const res = await fetch(base + path, {
            method,
            headers: { 'Content-Type': 'application/json', ...(cookie ? { cookie } : {}) },
            body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
            redirect: 'manual',
        });
        const set = res.headers.getSetCookie().find((c) => c.startsWith('tl_session='));
        if (set) cookie = set.split(';')[0];
        const text = await res.text();
        let json: any = null;
        try {
            json = JSON.parse(text);
        } catch {
            json = text;
        }
        return { status: res.status, body: json, setCookie: set };
    };
}

export async function newAccount(): Promise<Account> {
    const email = randomEmail();
    const password = crypto.randomBytes(12).toString('hex');
    const call = client();
    const res = await call('POST', '/api/auth/signup', { email, password });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    created.push(res.body.user.id);
    // Sign-up sends an email check; it is deleted from Mailpit with the account
    mailedTo.add(email);
    return { id: res.body.user.id, email, password, call };
}

// Keeps a user made outside newAccount() on the delete list
export const remember = (userId: string) => created.push(userId);

export async function newProject(account: Account, name = 'Test project') {
    const res = await account.call('POST', '/api/projects', { name });
    assert.equal(res.status, 201);
    return { id: res.body.project.id as string, key: res.body.key as string };
}

export const ingest = (key: string, path: string, init: RequestInit = {}) =>
    fetch(INGEST + path, { ...init, headers: { 'Content-Type': 'application/json', 'x-api-key': key, ...init.headers } });

// One trace with an AI call step, as the SDK sends it
export function traceEvents(opts: {
    name: string;
    model?: string;
    promptTokens?: number;
    completionTokens?: number;
    totalTokens?: number;
    status?: 'ok' | 'error';
    userId?: string;
    sessionId?: string;
    tags?: string[];
    input?: string;
    output?: string;
    ageHours?: number;
}) {
    const traceId = crypto.randomUUID();
    const time = new Date(Date.now() - (opts.ageHours ?? 0) * 3600_000).toISOString();
    const prompt = opts.promptTokens ?? 0;
    const completion = opts.completionTokens ?? 0;
    const total = opts.totalTokens ?? prompt + completion;
    const events: unknown[] = [
        {
            kind: 'trace',
            data: {
                traceId,
                name: opts.name,
                input: opts.input ?? 'question',
                output: opts.output ?? 'answer',
                status: opts.status ?? 'ok',
                userId: opts.userId,
                sessionId: opts.sessionId,
                tags: opts.tags ?? [],
                totalTokens: total,
                latencyMs: 120,
                timestamp: time,
            },
        },
    ];
    if (opts.model !== undefined || total > 0) {
        events.push({
            kind: 'observation',
            data: {
                spanId: crypto.randomUUID(),
                traceId,
                type: 'generation',
                name: 'chat',
                model: opts.model,
                input: 'question',
                output: 'answer',
                promptTokens: prompt,
                completionTokens: completion,
                totalTokens: total,
                status: opts.status ?? 'ok',
                startTime: time,
                endTime: time,
                latencyMs: 100,
            },
        });
    }
    return { traceId, events };
}

export async function sendTraces(key: string, events: unknown[]) {
    const res = await ingest(key, '/v1/traces', { method: 'POST', body: JSON.stringify({ events }) });
    assert.equal(res.status, 202);
}

// Traces go through Kafka and the worker, so they arrive after a moment
export async function waitFor<T>(check: () => Promise<T | null | undefined | false>, what: string, timeoutMs = 30_000) {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
        const value = await check();
        if (value) return value;
        if (Date.now() > deadline) assert.fail(`Timed out waiting for ${what}. Is the worker running?`);
        await new Promise((resolve) => setTimeout(resolve, 500));
    }
}

export async function countRows(table: 'traces' | 'observations', projectId: string) {
    const result = await clickhouse.query({
        query: `SELECT count() AS n FROM ${table} WHERE project_id = {p:String}`,
        query_params: { p: projectId },
        format: 'JSONEachRow',
    });
    return Number((await result.json<{ n: string }>())[0].n);
}

export { prisma };

// ---------- Emails, read from Mailpit ----------

const mailedTo = new Set<string>();

async function emailsTo(address: string) {
    const res = await fetch(`${MAILPIT}/api/v1/search?query=${encodeURIComponent(`to:"${address}"`)}`);
    assert.ok(res.ok, `Mailpit answered ${res.status}. Is it running (docker compose up -d)?`);
    const body = (await res.json()) as { messages: { ID: string; Subject: string }[] };
    return body.messages;
}

// Waits for an email to this address whose subject contains the given words, and returns its text
export async function waitForEmail(address: string, subject: string, timeoutMs = 15_000) {
    assert.match(address, TEST_EMAIL); // Only test addresses are read and later deleted
    mailedTo.add(address);
    const found = await waitFor(async () => (await emailsTo(address)).find((m) => m.Subject.includes(subject)), `the email "${subject}"`, timeoutMs);
    const message = await (await fetch(`${MAILPIT}/api/v1/message/${found.ID}`)).json();
    return message.Text as string;
}

export async function countEmails(address: string) {
    assert.match(address, TEST_EMAIL);
    mailedTo.add(address);
    return (await emailsTo(address)).length;
}

// The code in the link to this page, from an email's text
export function linkToken(text: string, page: string) {
    const match = text.match(new RegExp(`${page}\\?token=([A-Za-z0-9_-]+)`));
    assert.ok(match, `No ${page} link in:\n${text}`);
    return match[1];
}

async function deleteEmails() {
    const ids: string[] = [];
    for (const address of mailedTo) ids.push(...(await emailsTo(address).catch(() => [])).map((m) => m.ID));
    if (ids.length > 0) {
        await fetch(`${MAILPIT}/api/v1/messages`, {
            method: 'DELETE',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ IDs: ids }),
        }).catch(() => {});
    }
}
