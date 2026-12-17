import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@llm-obs/db';
import { getCurrentUser, notFound, unauthorized } from '@/lib/auth';

type Context = { params: Promise<{ id: string }> };

// Rename a dataset
export async function PATCH(req: NextRequest, context: Context) {
    const user = await getCurrentUser();
    if (!user) return unauthorized();

    const { name } = (await req.json()) as { name?: string };
    if (!name?.trim()) {
        return NextResponse.json({ error: 'Dataset name is required' }, { status: 400 });
    }

    const { id } = await context.params;
    const { count } = await prisma.goldenDataset.updateMany({
        where: { id, project: { userId: user.id } },
        data: { name: name.trim() },
    });
    if (count === 0) return notFound('Dataset');
    return NextResponse.json({ ok: true });
}

// Delete a dataset with its questions and eval runs
export async function DELETE(_req: NextRequest, context: Context) {
    const user = await getCurrentUser();
    if (!user) return unauthorized();

    const { id } = await context.params;
    const { count } = await prisma.goldenDataset.deleteMany({
        where: { id, project: { userId: user.id } },
    });
    if (count === 0) return notFound('Dataset');
    return NextResponse.json({ ok: true });
}
