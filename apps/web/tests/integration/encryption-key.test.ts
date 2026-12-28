// Changing ENCRYPTION_KEY: saved OpenAI and Gemini keys are re-encrypted with the new key, after
// which the old one is no longer needed. Works only on this test's own user, never on others.
import assert from 'node:assert/strict';
import { createCipheriv, randomBytes } from 'node:crypto';
import { describe, test } from 'node:test';
import { decrypt, encrypt, keyId } from '../../src/lib/encryption';
import { reencryptProviderKeys } from '../../src/lib/provider-keys';
import { newAccount, prisma, useTestAccounts } from './helpers';

useTestAccounts();

const OLD = randomBytes(32).toString('hex');
const NEW = randomBytes(32).toString('hex');
const UNKNOWN = randomBytes(32).toString('hex');
const owner = (userId: string, provider: string) => Buffer.from(`${userId}:${provider}`);

// How keys were saved before this change: no key id in front
function legacy(plain: string, hexKey: string, aad: Buffer) {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', Buffer.from(hexKey, 'hex'), iv).setAAD(aad);
    const text = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), text]).toString('base64');
}

// Runs fn with these encryption settings, then puts the real ones back
async function withKeys<T>(env: { ENCRYPTION_KEY: string; ENCRYPTION_KEY_OLD?: string }, fn: () => Promise<T>) {
    const saved = { ENCRYPTION_KEY: process.env.ENCRYPTION_KEY, ENCRYPTION_KEY_OLD: process.env.ENCRYPTION_KEY_OLD };
    process.env.ENCRYPTION_KEY = env.ENCRYPTION_KEY;
    if (env.ENCRYPTION_KEY_OLD) process.env.ENCRYPTION_KEY_OLD = env.ENCRYPTION_KEY_OLD;
    else delete process.env.ENCRYPTION_KEY_OLD;
    try {
        return await fn();
    } finally {
        for (const [name, value] of Object.entries(saved)) {
            if (value === undefined) delete process.env[name];
            else process.env[name] = value;
        }
    }
}

describe('changing ENCRYPTION_KEY', () => {
    test('re-encrypts saved keys with the new key, once, and leaves unreadable ones alone', async () => {
        const user = await newAccount();
        const openai = `sk-test-${randomBytes(16).toString('hex')}`;
        const gemini = `AIza-test-${randomBytes(16).toString('hex')}`;
        const rows = (await prisma.providerKey.findMany({ where: { userId: user.id }, orderBy: { provider: 'asc' } }));
        assert.equal(rows.length, 0);

        // One key saved by the current code, one saved before key ids existed, both with the old key
        await prisma.providerKey.createMany({
            data: [
                { userId: user.id, provider: 'openai', encrypted: encrypt(openai, owner(user.id, 'openai'), { ENCRYPTION_KEY: OLD }), lastFour: openai.slice(-4) },
                { userId: user.id, provider: 'gemini', encrypted: legacy(gemini, OLD, owner(user.id, 'gemini')), lastFour: gemini.slice(-4) },
            ],
        });
        const mine = { userId: user.id };

        const first = await withKeys({ ENCRYPTION_KEY: NEW, ENCRYPTION_KEY_OLD: OLD }, () => reencryptProviderKeys(mine));
        assert.deepEqual(first, { reencrypted: 2, alreadyCurrent: 0, unreadable: [] });

        // Both now name the new key, and the new key alone reads them
        const after = await prisma.providerKey.findMany({ where: mine });
        const plain: Record<string, string> = {};
        for (const row of after) {
            assert.ok(row.encrypted.startsWith(`v2:${keyId(Buffer.from(NEW, 'hex'))}:`), row.provider);
            plain[row.provider] = decrypt(row.encrypted, owner(user.id, row.provider), { ENCRYPTION_KEY: NEW });
        }
        assert.deepEqual(plain, { openai, gemini });

        // Running it again changes nothing
        const again = await withKeys({ ENCRYPTION_KEY: NEW }, () => reencryptProviderKeys(mine));
        assert.deepEqual(again, { reencrypted: 0, alreadyCurrent: 2, unreadable: [] });

        // A key saved with a key that is not configured is reported and left as it was
        const lost = encrypt(gemini, owner(user.id, 'gemini'), { ENCRYPTION_KEY: UNKNOWN });
        await prisma.providerKey.update({ where: { userId_provider: { userId: user.id, provider: 'gemini' } }, data: { encrypted: lost } });
        const third = await withKeys({ ENCRYPTION_KEY: NEW, ENCRYPTION_KEY_OLD: OLD }, () => reencryptProviderKeys(mine));
        assert.deepEqual(third, { reencrypted: 0, alreadyCurrent: 1, unreadable: [{ userId: user.id, provider: 'gemini' }] });
        const gem = await prisma.providerKey.findUniqueOrThrow({ where: { userId_provider: { userId: user.id, provider: 'gemini' } } });
        assert.equal(gem.encrypted, lost);
    });
});
