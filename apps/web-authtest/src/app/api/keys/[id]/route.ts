import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@llm-obs/db';
import { getCurrentUser, notFound, unauthorized } from '@/lib/auth';

// Revoke a key: it stops working on the next request
export async function DELETE(_req: NextRequest, context: { params: Promise<{ id: string }> }) {
    const user = await getCurrentUser();
    if (!user) return unauthorized();

    const { id } = await context.params;
    const { count } = await prisma.apiKey.deleteMany({
        where: { id, project: { userId: user.id } },
    });
    if (count === 0) return notFound('API key');
    return NextResponse.json({ ok: true });
}
