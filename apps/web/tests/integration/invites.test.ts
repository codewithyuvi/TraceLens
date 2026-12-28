// Invite-only sign-up. Starts two more copies of the built web app on other ports: one with the
// production default (sign-up closed), one closed except for people at example.test.
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { client, countEmails, newAccount, prisma, randomEmail, remember, useTestAccounts, waitFor, waitForEmail } from './helpers';

useTestAccounts();

const CLOSED = 'http://localhost:3011';
const DOMAINS = 'http://localhost:3012';
const NEXT = path.resolve('../../node_modules/next/dist/bin/next');
const servers: ChildProcess[] = [];

async function startWeb(port: number, env: Record<string, string | undefined>) {
    const child = spawn(process.execPath, [NEXT, 'start', '-p', String(port)], {
        cwd: process.cwd(),
        env: { ...process.env, ...env },
        stdio: 'ignore',
    });
    servers.push(child);
    await waitFor(async () => (await fetch(`http://localhost:${port}/login`).catch(() => null))?.ok, `the web app on port ${port}`, 60_000);
}

const password = () => crypto.randomBytes(12).toString('hex');
const inviteToken = (text: string) => {
    const match = text.match(/\/login\?invite=([A-Za-z0-9_-]+)/);
    assert.ok(match, `No invite link in:\n${text}`);
    return match[1];
};
const page = async (url: string) => (await fetch(url)).text();

describe('invite-only sign-up', () => {
    before(async () => {
        const { ALLOW_SIGNUP: _unset, SIGNUP_DOMAINS: _none, ...rest } = process.env;
        await Promise.all([
            startWeb(3011, { ...rest, ALLOW_SIGNUP: undefined, SIGNUP_DOMAINS: undefined }),
            startWeb(3012, { ALLOW_SIGNUP: 'false', SIGNUP_DOMAINS: 'example.test' }),
        ]);
    });
    after(() => {
        for (const child of servers) child.kill();
    });

    test('in production a stranger cannot sign up, and the pages say to ask for an invite', async () => {
        const stranger = randomEmail();
        const res = await client(CLOSED)('POST', '/api/auth/signup', { email: stranger, password: password() });
        assert.equal(res.status, 403);
        assert.match(res.body.error, /invite only/);
        assert.equal(await prisma.user.findUnique({ where: { email: stranger } }), null);

        const login = await page(`${CLOSED}/login?mode=signup`);
        assert.ok(login.includes('Ask someone with an account to invite you'));
        assert.ok(!login.includes('No account? Create one'));
        assert.ok(!(await page(`${CLOSED}/`)).includes('/login?mode=signup'));
    });

    test('an invited person can sign up once, with the invited email only', async () => {
        const inviter = await newAccount();
        const invitee = randomEmail();
        const sent = await inviter.call('POST', '/api/invites', { email: invitee });
        assert.equal(sent.status, 201, JSON.stringify(sent.body));
        assert.deepEqual((await inviter.call('GET', '/api/invites')).body.invites.map((i: { email: string }) => i.email), [invitee]);

        const text = await waitForEmail(invitee, "You're invited to TraceLens");
        assert.ok(text.includes(inviter.email), 'The email says who sent the invite');
        const invite = inviteToken(text);

        // The link opens the sign-up form with the invited email filled in
        const form = await page(`${CLOSED}/login?invite=${invite}`);
        assert.ok(form.includes('You were invited to TraceLens') && form.includes(invitee));

        const otherEmail = await client(CLOSED)('POST', '/api/auth/signup', { email: randomEmail(), password: password(), invite });
        assert.equal(otherEmail.status, 403);
        assert.match(otherEmail.body.error, new RegExp(`This invite is for ${invitee}`));
        const short = await client(CLOSED)('POST', '/api/auth/signup', { email: invitee, password: 'short', invite });
        assert.equal(short.status, 400);

        const call = client(CLOSED);
        const res = await call('POST', '/api/auth/signup', { email: invitee, password: password(), invite });
        assert.equal(res.status, 201, JSON.stringify(res.body));
        remember(res.body.user.id);
        assert.equal((await call('GET', '/api/invites')).status, 200, 'Logged in');
        const user = await prisma.user.findUniqueOrThrow({ where: { email: invitee } });
        assert.ok(user.emailVerifiedAt, 'The invite confirms the email');
        assert.equal(await countEmails(invitee), 1, 'No separate email check');

        const again = await client(CLOSED)('POST', '/api/auth/signup', { email: invitee, password: password(), invite });
        assert.equal(again.status, 403);
        assert.match(again.body.error, /already used/);
        assert.deepEqual((await inviter.call('GET', '/api/invites')).body.invites, []);
    });

    test('invites are refused for existing accounts and twice a minute; cancelled and expired links stop working', async () => {
        const inviter = await newAccount();
        const other = await newAccount();
        assert.equal((await inviter.call('POST', '/api/invites', { email: other.email })).status, 409);
        assert.equal((await inviter.call('POST', '/api/invites', { email: 'not an email' })).status, 400);

        const cancelled = randomEmail();
        assert.equal((await inviter.call('POST', '/api/invites', { email: cancelled })).status, 201);
        assert.equal((await inviter.call('POST', '/api/invites', { email: cancelled })).status, 429);
        const token = inviteToken(await waitForEmail(cancelled, "You're invited"));
        const [{ id }] = (await inviter.call('GET', '/api/invites')).body.invites;
        assert.equal((await other.call('DELETE', `/api/invites/${id}`)).status, 404, "Not someone else's invite");
        assert.equal((await inviter.call('DELETE', `/api/invites/${id}`)).status, 200);
        const usedCancelled = await client(CLOSED)('POST', '/api/auth/signup', { email: cancelled, password: password(), invite: token });
        assert.equal(usedCancelled.status, 403);
        assert.match(usedCancelled.body.error, /not valid/);

        const expired = randomEmail();
        assert.equal((await inviter.call('POST', '/api/invites', { email: expired })).status, 201);
        const expiredToken = inviteToken(await waitForEmail(expired, "You're invited"));
        await prisma.invite.updateMany({ where: { email: expired }, data: { expiresAt: new Date(Date.now() - 1000) } });
        const usedExpired = await client(CLOSED)('POST', '/api/auth/signup', { email: expired, password: password(), invite: expiredToken });
        assert.equal(usedExpired.status, 403);
        assert.match(usedExpired.body.error, /expired/);
    });

    test('people at an allowed domain sign up after opening a link sent to their email', async () => {
        const form = await page(`${DOMAINS}/login?mode=signup`);
        assert.ok(form.includes('Email me a link') && form.includes('example.test'));

        const email = randomEmail();
        const first = await client(DOMAINS)('POST', '/api/auth/signup', { email });
        assert.equal(first.status, 202);
        assert.ok(first.body.message.includes(email));
        assert.equal(await prisma.user.findUnique({ where: { email } }), null, 'No account until the link is opened');

        const invite = inviteToken(await waitForEmail(email, 'Finish creating your TraceLens account'));
        const res = await client(DOMAINS)('POST', '/api/auth/signup', { email, password: password(), invite });
        assert.equal(res.status, 201, JSON.stringify(res.body));
        remember(res.body.user.id);
        assert.ok((await prisma.user.findUniqueOrThrow({ where: { email } })).emailVerifiedAt);

        // Trying again gets the same answer, and the email says the account exists
        const again = await client(DOMAINS)('POST', '/api/auth/signup', { email });
        assert.equal(again.status, 202);
        await waitForEmail(email, 'You already have a TraceLens account');

        // ALLOW_SIGNUP="false" still keeps out everyone else
        const stranger = await client(DOMAINS)('POST', '/api/auth/signup', { email: `stranger-${crypto.randomBytes(4).toString('hex')}@elsewhere.test`, password: password() });
        assert.equal(stranger.status, 403);
    });
});
