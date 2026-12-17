import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@llm-obs/db';
import { getCurrentUser, notFound, unauthorized } from '@/lib/auth';

// Delete one version of a prompt, and the eval runs that used it
export async function DELETE(_req: NextRequest, context: { params: Promise<{ id: string }> }) {
    const user = await getCurrentUser();
    if (!user) return unauthorized();

    const { id } = await context.params;
    const prompt = await prisma.promptVersion.findFirst({
        where: { id, project: { userId: user.id } },
    });
    if (!prompt) return notFound('Prompt');

    // Apps are using the live version, so it can only go together with the whole prompt
    const others = await prisma.promptVersion.count({
        where: { projectId: prompt.projectId, name: prompt.name, id: { not: id } },
    });
    const { count } = await prisma.promptVersion.deleteMany({
        where: { id, ...(others > 0 ? { isActive: false } : {}) },
    });
    if (count === 0) {
        return NextResponse.json({ error: 'Make another version live first' }, { status: 409 });
    }
    return NextResponse.json({ ok: true });
}
