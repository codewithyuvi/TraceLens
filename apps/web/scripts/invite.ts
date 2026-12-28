// Invites someone to create an account, for example the first account on a new server, where
// sign-up is closed:
//
//   npm run accounts:invite -- you@example.com
//
// Emails the link when SMTP_URL is set, and always prints it.
import { prisma } from '@llm-obs/db';
import { canSendEmail } from '../src/lib/email';
import { createInvite, INVITE_DAYS, inviteLink, sendInviteEmail } from '../src/lib/invites';

async function main() {
    const email = (process.argv[2] ?? '').trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        console.error('Usage: npm run accounts:invite -- name@example.com');
        process.exitCode = 1;
        return;
    }

    const result = await createInvite(email, null);
    if (!result.ok) {
        console.error(
            result.error === 'exists'
                ? `${email} already has an account. They can log in, or reset their password from the login page.`
                : `An invite was made for ${email} less than a minute ago. Wait a minute to make a new one.`
        );
        process.exitCode = 1;
        return;
    }

    console.log(`Invite for ${email}, which works for ${INVITE_DAYS} days:\n\n  ${inviteLink(result.token)}\n`);
    if (canSendEmail()) {
        await sendInviteEmail(email, result.token, null);
        console.log(`Also emailed to ${email}.`);
    } else {
        console.log('SMTP_URL is not set, so it was not emailed: send them the link yourself.');
    }
}

main()
    .catch((err) => {
        console.error(err instanceof Error ? err.message : err);
        process.exitCode = 1;
    })
    .finally(() => prisma.$disconnect());
