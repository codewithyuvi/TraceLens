import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
    WEB,
    client,
    countEmails,
    linkToken,
    newAccount,
    prisma,
    randomEmail,
    useTestAccounts,
    waitForEmail,
} from './helpers';

useTestAccounts();

const forgot = (email: string) => client()('POST', '/api/auth/forgot-password', { email });

describe('email checks', () => {
    test('sign-up sends an email check, and its link confirms the address once', async () => {
        const account = await newAccount();
        assert.equal((await prisma.user.findUniqueOrThrow({ where: { id: account.id } })).emailVerifiedAt, null);

        const text = await waitForEmail(account.email, 'Confirm your email');
        const token = linkToken(text, '/verify-email');

        const page = await (await fetch(`${WEB}/verify-email?token=${token}`)).text();
        assert.match(page, /Email confirmed/);
        assert.ok((await prisma.user.findUniqueOrThrow({ where: { id: account.id } })).emailVerifiedAt);

        const again = await (await fetch(`${WEB}/verify-email?token=${token}`)).text();
        assert.match(again, /already been used/);
    });

    test('the check can be sent again, but not twice within a minute', async () => {
        const account = await newAccount();
        await waitForEmail(account.email, 'Confirm your email');
        // Sign-up sent one moments ago
        const res = await account.call('POST', '/api/auth/verify-email');
        assert.equal(res.status, 429);
        assert.equal(await countEmails(account.email), 1);
    });
});

describe('password reset', () => {
    test('works once, logs out every other session, and the old password stops working', async () => {
        const account = await newAccount();
        const otherBrowser = client();
        assert.equal((await otherBrowser('POST', '/api/auth/login', { email: account.email, password: account.password })).status, 200);

        const asked = await forgot(account.email);
        assert.equal(asked.status, 200);
        assert.match(asked.body.message, /If an account uses that email/);
        const token = linkToken(await waitForEmail(account.email, 'Reset your TraceLens password'), '/reset-password');

        // A password that is too short is refused without using up the link
        const browser = client();
        const short = await browser('POST', '/api/auth/reset-password', { token, password: 'short' });
        assert.equal(short.status, 400);
        assert.equal(short.body.error, 'Password must be 8 to 200 characters');

        const newPassword = 'a-new-password-123';
        const reset = await browser('POST', '/api/auth/reset-password', { token, password: newPassword });
        assert.equal(reset.status, 200);
        // This browser is logged in; the two older sessions are not
        assert.equal((await browser('GET', '/api/projects')).status, 200);
        assert.equal((await account.call('GET', '/api/projects')).status, 401);
        assert.equal((await otherBrowser('GET', '/api/projects')).status, 401);

        const login = (password: string) => client()('POST', '/api/auth/login', { email: account.email, password });
        assert.equal((await login(account.password)).status, 401);
        assert.equal((await login(newPassword)).status, 200);

        // The link works once
        const reused = await client()('POST', '/api/auth/reset-password', { token, password: 'another-password-456' });
        assert.equal(reused.status, 400);
        assert.equal(reused.body.reason, 'used');
        assert.equal(reused.body.error, 'This link has already been used. Ask for a new one.');
        assert.equal((await login(newPassword)).status, 200);

        // Opening the link proved the inbox is theirs
        assert.ok((await prisma.user.findUniqueOrThrow({ where: { id: account.id } })).emailVerifiedAt);
    });

    test('an expired link is refused', async () => {
        const account = await newAccount();
        await forgot(account.email);
        const token = linkToken(await waitForEmail(account.email, 'Reset your TraceLens password'), '/reset-password');
        // As if the hour had passed
        await prisma.emailToken.updateMany({
            where: { userId: account.id, purpose: 'reset_password', usedAt: null },
            data: { expiresAt: new Date(Date.now() - 1000) },
        });

        const res = await client()('POST', '/api/auth/reset-password', { token, password: 'a-new-password-123' });
        assert.equal(res.status, 400);
        assert.equal(res.body.reason, 'expired');
        assert.equal((await client()('POST', '/api/auth/login', { email: account.email, password: account.password })).status, 200);
    });

    test('a made-up link is refused', async () => {
        const res = await client()('POST', '/api/auth/reset-password', { token: 'not-a-real-code', password: 'a-new-password-123' });
        assert.equal(res.status, 400);
        assert.equal(res.body.reason, 'invalid');
    });

    test('an unknown email gets the same answer and no email', async () => {
        const nobody = randomEmail();
        const res = await forgot(nobody);
        assert.equal(res.status, 200);
        assert.match(res.body.message, /If an account uses that email/);
        await new Promise((resolve) => setTimeout(resolve, 2000));
        assert.equal(await countEmails(nobody), 0);
    });

    test('asking twice within a minute sends one email, and only the newest link would work', async () => {
        const account = await newAccount();
        await forgot(account.email);
        await waitForEmail(account.email, 'Reset your TraceLens password');
        await forgot(account.email);
        await new Promise((resolve) => setTimeout(resolve, 2000));
        const resets = (await countEmails(account.email)) - 1; // One is the email check from sign-up
        assert.equal(resets, 1);
        assert.equal(await prisma.emailToken.count({ where: { userId: account.id, purpose: 'reset_password' } }), 1);
    });
});
