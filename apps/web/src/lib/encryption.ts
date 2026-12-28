import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';

// Encrypts secrets that must be read back, such as the OpenAI and Gemini keys users save.
//
// ENCRYPTION_KEY encrypts everything new. ENCRYPTION_KEY_OLD can list earlier keys, separated by
// commas, that may still be used to read. Each value records which key encrypted it:
//   v2:<key id>:<base64 of iv, auth tag and ciphertext>
// The key id is the start of the key's SHA-256, which names the key without revealing it.
// Values saved before key ids existed have no prefix; every key is tried on them.

const PREFIX = 'v2';

// The settings these read; process.env by default
type Env = Record<string, string | undefined>;

function parseKey(hex: string, name: string) {
    const key = Buffer.from(hex.trim(), 'hex');
    if (key.length !== 32 || hex.trim().length !== 64) throw new Error(`${name} must be 64 hex characters (see .env.example)`);
    return key;
}

export const keyId = (key: Buffer) => createHash('sha256').update(key).digest('hex').slice(0, 8);

export function keyring(env: Env = process.env) {
    const current = parseKey(env.ENCRYPTION_KEY ?? '', 'ENCRYPTION_KEY');
    const old = (env.ENCRYPTION_KEY_OLD ?? '')
        .split(',')
        .filter((k) => k.trim())
        .map((k) => parseKey(k, 'Each key in ENCRYPTION_KEY_OLD'));
    return { current, all: [current, ...old] };
}

export function encrypt(plain: string, aad: Buffer, env: Env = process.env) {
    const { current } = keyring(env);
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', current, iv).setAAD(aad);
    const text = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
    return `${PREFIX}:${keyId(current)}:${Buffer.concat([iv, cipher.getAuthTag(), text]).toString('base64')}`;
}

function open(data: Buffer, key: Buffer, aad: Buffer) {
    const decipher = createDecipheriv('aes-256-gcm', key, data.subarray(0, 12)).setAAD(aad).setAuthTag(data.subarray(12, 28));
    return Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]).toString('utf8');
}

const MISSING_KEY =
    'A saved secret was encrypted with a key that is not in ENCRYPTION_KEY or ENCRYPTION_KEY_OLD. ' +
    'Add the key it was saved with to ENCRYPTION_KEY_OLD (see docs/passwords.md).';

export function decrypt(stored: string, aad: Buffer, env: Env = process.env) {
    const { all } = keyring(env);
    const parts = stored.split(':');
    if (parts.length === 3 && parts[0] === PREFIX) {
        const key = all.find((k) => keyId(k) === parts[1]);
        if (!key) throw new Error(MISSING_KEY);
        return open(Buffer.from(parts[2], 'base64'), key, aad);
    }
    // Saved before key ids: the key that opens it is the right one, since GCM rejects any other
    const data = Buffer.from(stored, 'base64');
    for (const key of all) {
        try {
            return open(data, key, aad);
        } catch {
            // Not this key
        }
    }
    throw new Error(MISSING_KEY);
}

// True when the value is already encrypted with the current key
export function usesCurrentKey(stored: string, env: Env = process.env) {
    return stored.startsWith(`${PREFIX}:${keyId(keyring(env).current)}:`);
}
