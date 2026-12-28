import { NextRequest, NextResponse } from 'next/server';
import { Prisma, prisma } from '@llm-obs/db';
import { createSession, hashPassword, isEmail, passwordProblem, readCredentials } from '@/lib/auth';
import { sendVerifyEmail } from '@/lib/email-tokens';

export async function POST(req: NextRequest) {
    if (process.env.ALLOW_SIGNUP === 'false') {
        return NextResponse.json({ error: 'Sign up is turned off' }, { status: 403 });
    }

    const { email, password } = await readCredentials(req);
    if (!isEmail(email)) {
        return NextResponse.json({ error: 'Enter a valid email address' }, { status: 400 });
    }
    const problem = passwordProblem(password);
    if (problem) {
        return NextResponse.json({ error: problem }, { status: 400 });
    }

    try {
        const user = await prisma.user.create({
            data: { email, passwordHash: await hashPassword(password) },
        });
        await createSession(user.id);
        // The account works before the email is confirmed; a failed send must not undo it
        await sendVerifyEmail(user).catch((err) => console.error('[web] Could not send the email check:', err));
        return NextResponse.json({ user: { id: user.id, email } }, { status: 201 });
    } catch (err) {
        if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
            return NextResponse.json(
                { error: 'An account with this email already exists' },
                { status: 409 }
            );
        }
        throw err;
    }
}
