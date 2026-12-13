import { NextRequest, NextResponse } from 'next/server';
import { Prisma, prisma } from '@llm-obs/db';
import { createSession, hashPassword, readCredentials } from '@/lib/auth';

export async function POST(req: NextRequest) {
    if (process.env.ALLOW_SIGNUP === 'false') {
        return NextResponse.json({ error: 'Sign up is turned off' }, { status: 403 });
    }

    const { email, password } = await readCredentials(req);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return NextResponse.json({ error: 'Enter a valid email address' }, { status: 400 });
    }
    if (password.length < 8 || password.length > 200) {
        return NextResponse.json(
            { error: 'Password must be 8 to 200 characters' },
            { status: 400 }
        );
    }

    try {
        const user = await prisma.user.create({
            data: { email, passwordHash: await hashPassword(password) },
        });
        await createSession(user.id);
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
