import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@llm-obs/db';
import { isEmail } from '@/lib/auth';
import { sendResetEmail } from '@/lib/email-tokens';
import { log } from '@/lib/log';

// The same answer whether or not the account exists, so this cannot be used to find out who
// has one
const SENT = 'If an account uses that email, we sent it a link to choose a new password. Check your inbox.';

export async function POST(req: NextRequest) {
    const body = (await req.json().catch(() => null)) as { email?: unknown } | null;
    const email = typeof body?.email === 'string' ? body.email.trim().toLowerCase() : '';
    if (!isEmail(email)) {
        return NextResponse.json({ error: 'Enter a valid email address' }, { status: 400 });
    }

    const user = await prisma.user.findUnique({ where: { email }, select: { id: true, email: true } });
    if (user) {
        // Not awaited: waiting for the mail server would make the answer slower when the account
        // exists, which would give it away
        void sendResetEmail(user).catch((err) => log.error('Could not send a password reset email', { err }));
    }
    return NextResponse.json({ message: SENT });
}
