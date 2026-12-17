import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { prisma } from '@llm-obs/db';
import type { ProviderId } from './providers';

// These keys must be readable to call the provider, so they are encrypted instead of hashed
function encryptionKey() {
    const key = Buffer.from(process.env.ENCRYPTION_KEY ?? '', 'hex');
    if (key.length !== 32) throw new Error('ENCRYPTION_KEY must be 64 hex characters (see .env.example)');
    return key;
}

// Ties a stored key to its owner, so a copy in another user's row cannot be decrypted
const owner = (userId: string, provider: ProviderId) => Buffer.from(`${userId}:${provider}`);

export async function saveProviderKey(userId: string, provider: ProviderId, key: string) {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', encryptionKey(), iv).setAAD(owner(userId, provider));
    const text = Buffer.concat([cipher.update(key, 'utf8'), cipher.final()]);
    const encrypted = Buffer.concat([iv, cipher.getAuthTag(), text]).toString('base64');
    const data = { encrypted, lastFour: key.slice(-4) };
    await prisma.providerKey.upsert({
        where: { userId_provider: { userId, provider } },
        create: { userId, provider, ...data },
        update: data,
    });
}

export async function getProviderKey(userId: string, provider: ProviderId): Promise<string | null> {
    const record = await prisma.providerKey.findUnique({
        where: { userId_provider: { userId, provider } },
    });
    if (!record) return null;

    const data = Buffer.from(record.encrypted, 'base64');
    const decipher = createDecipheriv('aes-256-gcm', encryptionKey(), data.subarray(0, 12))
        .setAAD(owner(userId, provider))
        .setAuthTag(data.subarray(12, 28));
    return Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]).toString('utf8');
}
