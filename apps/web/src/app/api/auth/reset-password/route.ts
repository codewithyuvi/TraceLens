import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@llm-obs/db';
import { clearFailures, createSession, endAllSessions, hashPassword, passwordProblem } from '@/lib/auth';
import { TOKEN_ERRORS, redeemToken } from '@/lib/email-tokens';

export async function POST(req: NextRequest) {
    const body = (await req.json().catch(() => null)) as { token?: unknown; password?: unknown } | null;
    const token = typeof body?.token === 'string' ? body.token : '';
    const password = typeof body?.password === 'string' ? body.password : '';

    // Checked before the link is used up, so a mistyped password does not waste it
    const problem = passwordProblem(password);
    if (problem) {
        return NextResponse.json({ error: problem }, { status: 400 });
    }

    const result = await redeemToken(token, 'reset_password');
    if (!result.ok) {
        return NextResponse.json({ error: TOKEN_ERRORS[result.error], reason: result.error }, { status: 400 });
    }

    const user = await prisma.user.update({
        where: { id: result.userId },
        data: { passwordHash: await hashPassword(password) },
        select: { id: true, email: true, emailVerifiedAt: true },
    });
    // Opening the link proves the user reads this inbox
    if (!user.emailVerifiedAt) {
        await prisma.user.update({ where: { id: user.id }, data: { emailVerifiedAt: new Date() } });
    }
    // Anyone logged in with the old password is logged out, then this browser is logged in
    await endAllSessions(user.id);
    clearFailures(user.email);
    await createSession(user.id);
    return NextResponse.json({ ok: true });
}
