// Saves every OpenAI and Gemini key again with the current ENCRYPTION_KEY.
//
//   npm run encryption:rotate
//
// Before running it, set the new key in ENCRYPTION_KEY and the old one in ENCRYPTION_KEY_OLD.
// See docs/passwords.md.
import { prisma } from '@llm-obs/db';
import { keyId, keyring } from '../src/lib/encryption';
import { reencryptProviderKeys } from '../src/lib/provider-keys';

async function main() {
    const { current, all } = keyring();
    console.log(`Current key: ${keyId(current)}. Old keys accepted for reading: ${all.slice(1).map(keyId).join(', ') || 'none'}`);

    const { reencrypted, alreadyCurrent, unreadable } = await reencryptProviderKeys();
    console.log(`Saved again with the current key: ${reencrypted}. Already on it: ${alreadyCurrent}.`);

    if (unreadable.length > 0) {
        console.error(`\nCould not read ${unreadable.length} saved key(s), so they were left as they are:`);
        for (const u of unreadable) console.error(`  user ${u.userId}, ${u.provider}`);
        console.error('Add the key they were saved with to ENCRYPTION_KEY_OLD and run this again, or ask those users to save their key again.');
        process.exitCode = 1;
        return;
    }
    console.log('\nEvery saved key uses the current ENCRYPTION_KEY. You can now remove ENCRYPTION_KEY_OLD.');
}

main()
    .catch((err) => {
        console.error(err instanceof Error ? err.message : err);
        process.exitCode = 1;
    })
    .finally(() => prisma.$disconnect());
