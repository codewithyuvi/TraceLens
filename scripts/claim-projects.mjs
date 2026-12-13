// Gives projects created before login existed to one account.
// Usage: npm run projects:claim -- you@example.com
import { PrismaClient } from '@prisma/client';

const email = process.argv[2]?.trim().toLowerCase();
if (!email) {
  console.error('Usage: npm run projects:claim -- <email of your account>');
  process.exit(1);
}

const prisma = new PrismaClient();
try {
  const user = await prisma.user.findUnique({ where: { email } });
  if (!user) {
    console.error(`No account for ${email}. Sign up in the dashboard first.`);
    process.exitCode = 1;
  } else {
    const { count } = await prisma.project.updateMany({
      where: { userId: null },
      data: { userId: user.id },
    });
    console.log(`Assigned ${count} project(s) to ${email}.`);
  }
} finally {
  await prisma.$disconnect();
}
