import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@llm-obs/db';
import { getCurrentUser, notFound, unauthorized } from '@/lib/auth';

type Context = { params: Promise<{ id: string }> };

// Change a question and its expected answer
export async function PATCH(req: NextRequest, context: Context) {
    const user = await getCurrentUser();
    if (!user) return unauthorized();

    const { input, expectedOutput } = (await req.json()) as {
        input?: string;
        expectedOutput?: string;
    };
    if (!input?.trim() || !expectedOutput?.trim()) {
        return NextResponse.json({ error: 'input and expectedOutput are required' }, { status: 400 });
    }

    const { id } = await context.params;
    const { count } = await prisma.goldenDatasetItem.updateMany({
        where: { id, dataset: { project: { userId: user.id } } },
        data: { input: input.trim(), expectedOutput: expectedOutput.trim() },
    });
    if (count === 0) return notFound('Question');
    return NextResponse.json({ ok: true });
}

// Delete a question and its results in past evals
export async function DELETE(_req: NextRequest, context: Context) {
    const user = await getCurrentUser();
    if (!user) return unauthorized();

    const { id } = await context.params;
    const { count } = await prisma.goldenDatasetItem.deleteMany({
        where: { id, dataset: { project: { userId: user.id } } },
    });
    if (count === 0) return notFound('Question');
    return NextResponse.json({ ok: true });
}
