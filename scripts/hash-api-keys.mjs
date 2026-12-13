// One-time upgrade: replaces readable API keys with their hashes. Existing keys keep working.
// Usage: npm run db:hash-keys   (safe to run more than once)
import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();
try {
  const columns = await prisma.$queryRawUnsafe(
    `SELECT column_name FROM information_schema.columns
     WHERE table_schema = current_schema() AND table_name = 'ApiKey'`
  );
  if (!columns.some((c) => c.column_name === 'key')) {
    console.log('Nothing to do: API keys are not stored in readable form.');
  } else {
    // One transaction, so a failure leaves the table as it was
    const results = await prisma.$transaction(
      [
        `ALTER TABLE "ApiKey" ADD COLUMN "keyHash" TEXT, ADD COLUMN "preview" TEXT`,
        `UPDATE "ApiKey" SET
           "keyHash" = encode(sha256(convert_to("key", 'UTF8')), 'hex'),
           "preview" = left("key", 7) || '...' || right("key", 4)`,
        `ALTER TABLE "ApiKey" ALTER COLUMN "keyHash" SET NOT NULL, ALTER COLUMN "preview" SET NOT NULL`,
        `CREATE UNIQUE INDEX "ApiKey_keyHash_key" ON "ApiKey"("keyHash")`,
        `ALTER TABLE "ApiKey" DROP COLUMN "key"`,
      ].map((sql) => prisma.$executeRawUnsafe(sql))
    );
    console.log(`Hashed ${results[1]} API key(s).`);
  }
} finally {
  await prisma.$disconnect();
}
