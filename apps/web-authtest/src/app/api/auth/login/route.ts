import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@llm-obs/db';
import {
    clearFailures,
    createSession,
    isLockedOut,
    readCredentials,
    recordFailure,
    verifyPassword,
} from '@/lib/auth';

export async function POST(req: NextRequest) {
    const { email, password } = await readCredentials(req);
    if (!email || !password || password.length > 200) {
        return NextResponse.json({ error: 'Email and password are required' }, { status: 400 });
    }
    if (isLockedOut(email)) {
        return NextResponse.json(
            { error: 'Too many failed attempts. Try again in 15 minutes.' },
            { status: 429 }
        );
    }

    const user = await prisma.user.findUnique({ where: { email } });
    if (!(await verifyPassword(password, user?.passwordHash)) || !user) {
        recordFailure(email);
        return NextResponse.json({ error: 'Wrong email or password' }, { status: 401 });
    }

    clearFailures(email);
    await createSession(user.id);
    return NextResponse.json({ user: { id: user.id, email: user.email } });
}
