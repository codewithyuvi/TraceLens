import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@llm-obs/db';
import { getCurrentUser, notFound, unauthorized } from '@/lib/auth';
import { deleteProjectTraces } from '@/lib/clickhouse';

type Context = { params: Promise<{ id: string }> };

// Rename a project
export async function PATCH(req: NextRequest, context: Context) {
    const user = await getCurrentUser();
    if (!user) return unauthorized();

    const { name } = (await req.json()) as { name?: string };
    if (!name?.trim()) {
        return NextResponse.json({ error: 'Project name is required' }, { status: 400 });
    }

    const { id } = await context.params;
    const { count } = await prisma.project.updateMany({
        where: { id, userId: user.id },
        data: { name: name.trim() },
    });
    if (count === 0) return notFound('Project');
    return NextResponse.json({ ok: true });
}

// Delete a project with everything in it
export async function DELETE(_req: NextRequest, context: Context) {
    const user = await getCurrentUser();
    if (!user) return unauthorized();

    const { id } = await context.params;
    const project = await prisma.project.findFirst({ where: { id, userId: user.id } });
    if (!project) return notFound('Project');

    try {
        // Keys first, so no new traces come in. The project goes last, so that if removing
        // the traces fails it is still listed and can be deleted again.
        await prisma.apiKey.deleteMany({ where: { projectId: id } });
        await deleteProjectTraces(id);
        await prisma.project.delete({ where: { id } });
        return NextResponse.json({ ok: true });
    } catch (err) {
        console.error('[api/projects/[id]] Delete failed:', err);
        return NextResponse.json({ error: 'Failed to delete the project' }, { status: 500 });
    }
}
