import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@llm-obs/db';
import { getCurrentUser, isEmail, unauthorized } from '@/lib/auth';
import { createInvite, INVITES_PER_DAY, sendInviteEmail } from '@/lib/invites';
import { log } from '@/lib/log';

// The invites this user sent that can still be used
export async function GET() {
    const user = await getCurrentUser();
    if (!user) return unauthorized();

    const invites = await prisma.invite.findMany({
        where: { invitedById: user.id, usedAt: null, expiresAt: { gt: new Date() } },
        select: { id: true, email: true, expiresAt: true, createdAt: true },
        orderBy: { createdAt: 'desc' },
    });
    return NextResponse.json({ invites });
}

// Emails someone a link to create an account, even while sign-up is closed
export async function POST(req: NextRequest) {
    const user = await getCurrentUser();
    if (!user) return unauthorized();

    const body = (await req.json().catch(() => null)) as { email?: unknown } | null;
    const email = typeof body?.email === 'string' ? body.email.trim().toLowerCase() : '';
    if (!isEmail(email)) return NextResponse.json({ error: 'Enter a valid email address' }, { status: 400 });

    const result = await createInvite(email, user.id);
    if (!result.ok) {
        const answers = {
            exists: { error: 'This person already has an account.', status: 409 },
            'too-soon': { error: 'You invited this person less than a minute ago.', status: 429 },
            'too-many': { error: `You can send up to ${INVITES_PER_DAY} invites a day. Try again tomorrow.`, status: 429 },
        } as const;
        const { error, status } = answers[result.error];
        return NextResponse.json({ error }, { status });
    }

    try {
        await sendInviteEmail(email, result.token, user.email);
    } catch (err) {
        // No email went out, so no one can use this invite: remove it, so they can try again now
        await log.error('Could not send an invite', { err });
        await prisma.invite.delete({ where: { id: result.id } }).catch(() => {});
        return NextResponse.json({ error: 'Could not send the email. Try again later.' }, { status: 502 });
    }
    return NextResponse.json({ invite: { id: result.id, email, expiresAt: result.expiresAt } }, { status: 201 });
}
