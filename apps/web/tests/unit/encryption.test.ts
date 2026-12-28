import assert from 'node:assert/strict';
import { createCipheriv, randomBytes } from 'node:crypto';
import { test } from 'node:test';
import { decrypt, encrypt, keyId, usesCurrentKey } from '../../src/lib/encryption';

const OLD = randomBytes(32).toString('hex');
const NEW = randomBytes(32).toString('hex');
const OTHER = randomBytes(32).toString('hex');
const aad = Buffer.from('user-1:openai');

// How values were saved before key ids: base64 of iv, auth tag and ciphertext
function legacy(plain: string, hexKey: string, data = aad) {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', Buffer.from(hexKey, 'hex'), iv).setAAD(data);
    const text = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), text]).toString('base64');
}

test('encrypts with the current key and names it', () => {
    const env = { ENCRYPTION_KEY: OLD };
    const stored = encrypt('sk-secret', aad, env);
    assert.match(stored, new RegExp(`^v2:${keyId(Buffer.from(OLD, 'hex'))}:`));
    assert.ok(!stored.includes('sk-secret'));
    assert.equal(decrypt(stored, aad, env), 'sk-secret');
    assert.ok(usesCurrentKey(stored, env));
    // Same text, new random iv each time
    assert.notEqual(encrypt('sk-secret', aad, env), stored);
});

test('after changing the key, old values are read with ENCRYPTION_KEY_OLD', () => {
    const stored = encrypt('sk-secret', aad, { ENCRYPTION_KEY: OLD });
    const rotated = { ENCRYPTION_KEY: NEW, ENCRYPTION_KEY_OLD: `${OTHER},${OLD}` };
    assert.equal(decrypt(stored, aad, rotated), 'sk-secret');
    assert.ok(!usesCurrentKey(stored, rotated));
    assert.ok(usesCurrentKey(encrypt('sk-secret', aad, rotated), rotated));

    // Without the old key, the error says what to do
    assert.throws(() => decrypt(stored, aad, { ENCRYPTION_KEY: NEW }), /not in ENCRYPTION_KEY or ENCRYPTION_KEY_OLD/);
});

test('values saved before key ids are read with whichever key opens them', () => {
    const stored = legacy('sk-from-before', OLD);
    assert.equal(decrypt(stored, aad, { ENCRYPTION_KEY: OLD }), 'sk-from-before');
    assert.equal(decrypt(stored, aad, { ENCRYPTION_KEY: NEW, ENCRYPTION_KEY_OLD: OLD }), 'sk-from-before');
    assert.ok(!usesCurrentKey(stored, { ENCRYPTION_KEY: OLD }));
    assert.throws(() => decrypt(stored, aad, { ENCRYPTION_KEY: NEW }), /not in ENCRYPTION_KEY or ENCRYPTION_KEY_OLD/);
});

test("a value copied into another user's row cannot be read", () => {
    const env = { ENCRYPTION_KEY: OLD };
    assert.throws(() => decrypt(encrypt('sk-secret', aad, env), Buffer.from('user-2:openai'), env));
    assert.throws(() => decrypt(legacy('sk-secret', OLD), Buffer.from('user-2:openai'), env));
});

test('keys must be 64 hex characters', () => {
    assert.throws(() => encrypt('x', aad, {}), /ENCRYPTION_KEY must be 64 hex characters/);
    assert.throws(() => encrypt('x', aad, { ENCRYPTION_KEY: 'abc' }), /ENCRYPTION_KEY must be 64 hex characters/);
    assert.throws(() => encrypt('x', aad, { ENCRYPTION_KEY: 'zz'.repeat(32) }), /ENCRYPTION_KEY must be 64 hex characters/);
    assert.throws(() => encrypt('x', aad, { ENCRYPTION_KEY: NEW, ENCRYPTION_KEY_OLD: 'short' }), /Each key in ENCRYPTION_KEY_OLD/);
});
