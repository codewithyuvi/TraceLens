import { Prisma, prisma } from '@llm-obs/db';
import { decrypt, encrypt, usesCurrentKey } from './encryption';
import type { ProviderId } from './providers';

// These keys must be readable to call the provider, so they are encrypted instead of hashed.
// See encryption.ts for how ENCRYPTION_KEY can be changed.

// Ties a stored key to its owner, so a copy in another user's row cannot be decrypted
const owner = (userId: string, provider: string) => Buffer.from(`${userId}:${provider}`);

export async function saveProviderKey(userId: string, provider: ProviderId, key: string) {
    const data = { encrypted: encrypt(key, owner(userId, provider)), lastFour: key.slice(-4) };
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
    return decrypt(record.encrypted, owner(userId, provider));
}

// Saves every key again with the current ENCRYPTION_KEY, reading each with whichever key opens it.
// Run after changing ENCRYPTION_KEY, with the old key in ENCRYPTION_KEY_OLD; then the old key
// can be removed. Safe to run again: keys already on the current key are left alone.
export async function reencryptProviderKeys(where: Prisma.ProviderKeyWhereInput = {}) {
    const rows = await prisma.providerKey.findMany({ where, select: { id: true, userId: true, provider: true, encrypted: true } });
    const result = { reencrypted: 0, alreadyCurrent: 0, unreadable: [] as { userId: string; provider: string }[] };

    for (const row of rows) {
        if (usesCurrentKey(row.encrypted)) {
            result.alreadyCurrent++;
            continue;
        }
        let plain: string;
        try {
            plain = decrypt(row.encrypted, owner(row.userId, row.provider));
        } catch {
            result.unreadable.push({ userId: row.userId, provider: row.provider });
            continue;
        }
        // Only if the row has not changed meanwhile, such as by the user saving a new key
        const { count } = await prisma.providerKey.updateMany({
            where: { id: row.id, encrypted: row.encrypted },
            data: { encrypted: encrypt(plain, owner(row.userId, row.provider)) },
        });
        if (count === 1) result.reencrypted++;
        else result.alreadyCurrent++;
    }
    return result;
}
