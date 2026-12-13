import crypto from 'node:crypto';

// Keys are long random strings, so a fast hash is enough (unlike passwords)
export const hashApiKey = (key: string) => crypto.createHash('sha256').update(key).digest('hex');

// `key` is shown to the user once; only `keyHash` and `preview` are stored
export function newApiKey() {
    const key = `tl_${crypto.randomBytes(16).toString('hex')}`;
    return {
        key,
        keyHash: hashApiKey(key),
        preview: `${key.slice(0, 7)}...${key.slice(-4)}`,
    };
}
