import { NextRequest, NextResponse } from 'next/server';
import { Prisma, prisma } from '@llm-obs/db';
import { createSession, hashPassword, isEmail, passwordProblem, readCredentials } from '@/lib/auth';
import { sendVerifyEmail } from '@/lib/email-tokens';
import {
    createInvite,
    domainAllowed,
    findInvite,
    INVITE_ERRORS,
    sendAlreadyHaveAccountEmail,
    sendInviteEmail,
    signupPolicy,
} from '@/lib/invites';
import { log } from '@/lib/log';

const EXISTS = 'An account with this email already exists';

// Creates an account. Who may: see signupPolicy in lib/invites.ts.
export async function POST(req: NextRequest) {
    const { email, password, invite } = await readCredentials(req);
    if (!isEmail(email)) {
        return NextResponse.json({ error: 'Enter a valid email address' }, { status: 400 });
    }
    if (invite) return signUpWithInvite(email, password, invite);

    const policy = signupPolicy();
    if (policy.open) return signUp(email, password);

    if (domainAllowed(email, policy)) {
        // The address is checked before the account exists: we email a link, which works like an
        // invite. The answer is the same whether or not an account exists, so it tells no one that.
        const result = await createInvite(email, null, 'confirm');
        if (result.ok) await sendInviteEmail(email, result.token, null, 'confirm');
        else if (result.error === 'exists') await sendAlreadyHaveAccountEmail(email);
        return NextResponse.json(
            { message: `We sent a link to ${email}. Open it to finish creating your account.` },
            { status: 202 }
        );
    }
    return NextResponse.json(
        { error: 'Sign-up is by invite only. Ask someone with an account to invite you.' },
        { status: 403 }
    );
}

async function signUp(email: string, password: string) {
    const problem = passwordProblem(password);
    if (problem) return NextResponse.json({ error: problem }, { status: 400 });

    try {
        const user = await prisma.user.create({
            data: { email, passwordHash: await hashPassword(password) },
        });
        await createSession(user.id);
        // The account works before the email is confirmed; a failed send must not undo it
        await sendVerifyEmail(user).catch((err) => log.error('Could not send the email check', { err }));
        return NextResponse.json({ user: { id: user.id, email } }, { status: 201 });
    } catch (err) {
        if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
            return NextResponse.json({ error: EXISTS }, { status: 409 });
        }
        throw err;
    }
}

class InviteTaken extends Error {}

// Works even when sign-up is closed. The invite came to this email address, so it is confirmed.
async function signUpWithInvite(email: string, password: string, token: string) {
    const problem = passwordProblem(password);
    if (problem) return NextResponse.json({ error: problem }, { status: 400 });

    const found = await findInvite(token);
    if (!found.ok) return NextResponse.json({ error: found.error }, { status: 403 });
    if (found.invite.email !== email) {
        return NextResponse.json({ error: `This invite is for ${found.invite.email}. Sign up with that email.` }, { status: 403 });
    }

    const passwordHash = await hashPassword(password);
    try {
        // Using the invite and making the account happen together, so a failure keeps the invite
        const user = await prisma.$transaction(async (tx) => {
            const { count } = await tx.invite.updateMany({ where: { id: found.invite.id, usedAt: null }, data: { usedAt: new Date() } });
            if (count !== 1) throw new InviteTaken();
            return tx.user.create({ data: { email, passwordHash, emailVerifiedAt: new Date() } });
        });
        await createSession(user.id);
        return NextResponse.json({ user: { id: user.id, email } }, { status: 201 });
    } catch (err) {
        if (err instanceof InviteTaken) return NextResponse.json({ error: INVITE_ERRORS.used }, { status: 403 });
        if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
            return NextResponse.json({ error: EXISTS }, { status: 409 });
        }
        throw err;
    }
}
