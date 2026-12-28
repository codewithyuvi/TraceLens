// The emails the web app sends. Needs no mail server: without SMTP_URL nothing is sent.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { appUrl, linkEmail } from '../../src/lib/email';
import { passwordProblem } from '../../src/lib/auth';

test('a link email holds the link in both its text and HTML, with HTML escaped', () => {
    const email = linkEmail({
        to: 'a@example.test',
        subject: 'Reset',
        intro: 'Hello <b>you</b> & co',
        button: 'Choose a new password',
        link: 'https://tracelens.example/reset-password?token=abc&x="1"',
        outro: 'Bye',
    });
    assert.match(email.text, /Choose a new password: https:\/\/tracelens\.example\/reset-password\?token=abc&x="1"/);
    assert.ok(email.html.includes('Hello &lt;b&gt;you&lt;/b&gt; &amp; co'));
    assert.ok(email.html.includes('href="https://tracelens.example/reset-password?token=abc&amp;x=&quot;1&quot;"'));
    assert.ok(!email.html.includes('<b>you</b>'));
});

test('links point to APP_URL, without a trailing slash', () => {
    const before = process.env.APP_URL;
    process.env.APP_URL = 'https://tracelens.example/';
    assert.equal(appUrl(), 'https://tracelens.example');
    delete process.env.APP_URL;
    assert.equal(appUrl(), 'http://localhost:3002');
    if (before !== undefined) process.env.APP_URL = before;
});

test('new passwords must be 8 to 200 characters', () => {
    assert.equal(passwordProblem('1234567'), 'Password must be 8 to 200 characters');
    assert.equal(passwordProblem('12345678'), null);
    assert.equal(passwordProblem('x'.repeat(201)), 'Password must be 8 to 200 characters');
});
