import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@llm-obs/db';
import { getCurrentUser, notFound, unauthorized } from '@/lib/auth';
import { deleteProjectTraces } from '@/lib/clickhouse';
import { log } from '@/lib/log';

type Context = { params: Promise<{ id: string }> };

// Rename a project, or change how long its traces are kept
export async function PATCH(req: NextRequest, context: Context) {
    const user = await getCurrentUser();
    if (!user) return unauthorized();

    const body = (await req.json()) as { name?: unknown; retentionDays?: unknown };
    const data: { name?: string; retentionDays?: number | null } = {};
    if ('name' in body) {
        if (typeof body.name !== 'string' || !body.name.trim()) {
            return NextResponse.json({ error: 'Project name is required' }, { status: 400 });
        }
        data.name = body.name.trim();
    }
    if ('retentionDays' in body) {
        const days = body.retentionDays;
        // null keeps traces forever
        if (days !== null && !(Number.isInteger(days) && (days as number) >= 1 && (days as number) <= 3650)) {
            return NextResponse.json({ error: 'retentionDays must be 1 to 3650, or null' }, { status: 400 });
        }
        data.retentionDays = days as number | null;
    }
    if (Object.keys(data).length === 0) {
        return NextResponse.json({ error: 'Nothing to change' }, { status: 400 });
    }

    const { id } = await context.params;
    const { count } = await prisma.project.updateMany({ where: { id, userId: user.id }, data });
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
        await log.error('Could not delete a project', { err });
        return NextResponse.json({ error: 'Failed to delete the project' }, { status: 500 });
    }
}
