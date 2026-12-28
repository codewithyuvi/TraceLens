import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@llm-obs/db';
import { getCurrentUser, notFound, unauthorized } from '@/lib/auth';

// Cancels an invite this user sent: its link stops working
export async function DELETE(_req: NextRequest, context: { params: Promise<{ id: string }> }) {
    const user = await getCurrentUser();
    if (!user) return unauthorized();

    const { id } = await context.params;
    const { count } = await prisma.invite.deleteMany({ where: { id, invitedById: user.id, usedAt: null } });
    if (count === 0) return notFound('Invite');
    return NextResponse.json({ ok: true });
}
