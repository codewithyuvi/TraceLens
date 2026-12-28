import assert from 'node:assert/strict';
import { test } from 'node:test';
import { domainAllowed, signupMode, signupPolicy } from '../../src/lib/invites';

test('sign-up is open in development and closed in production unless ALLOW_SIGNUP says otherwise', () => {
    assert.equal(signupPolicy({ NODE_ENV: 'development' }).open, true);
    assert.equal(signupPolicy({}).open, true);
    assert.equal(signupPolicy({ NODE_ENV: 'production' }).open, false);
    assert.equal(signupPolicy({ NODE_ENV: 'production', ALLOW_SIGNUP: '' }).open, false);
    assert.equal(signupPolicy({ NODE_ENV: 'production', ALLOW_SIGNUP: 'true' }).open, true);
    assert.equal(signupPolicy({ NODE_ENV: 'production', ALLOW_SIGNUP: ' TRUE ' }).open, true);
    assert.equal(signupPolicy({ NODE_ENV: 'development', ALLOW_SIGNUP: 'false' }).open, false);
});

test('allowed domains match the exact domain only', () => {
    const policy = signupPolicy({ NODE_ENV: 'production', SIGNUP_DOMAINS: ' Acme.com, @acme.org ,' });
    assert.deepEqual(policy.domains, ['acme.com', 'acme.org']);
    assert.ok(domainAllowed('jo@acme.com', policy));
    assert.ok(domainAllowed('jo@ACME.org', policy));
    assert.ok(!domainAllowed('jo@eu.acme.com', policy));
    assert.ok(!domainAllowed('jo@notacme.com', policy));
    assert.ok(!domainAllowed('acme.com@evil.test', policy));
});

test('the sign-up form follows the policy', () => {
    assert.equal(signupMode(signupPolicy({ NODE_ENV: 'production', ALLOW_SIGNUP: 'true', SIGNUP_DOMAINS: 'acme.com' })), 'open');
    assert.equal(signupMode(signupPolicy({ NODE_ENV: 'production', SIGNUP_DOMAINS: 'acme.com' })), 'domains');
    assert.equal(signupMode(signupPolicy({ NODE_ENV: 'production' })), 'closed');
});
