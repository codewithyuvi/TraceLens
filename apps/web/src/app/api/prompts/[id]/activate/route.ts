import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@llm-obs/db';
import { getCurrentUser, notFound, unauthorized } from '@/lib/auth';

// Make this version the live one, which is what apps get from the SDK's getPrompt()
export async function POST(_req: NextRequest, context: { params: Promise<{ id: string }> }) {
    const user = await getCurrentUser();
    if (!user) return unauthorized();

    const { id } = await context.params;
    const prompt = await prisma.promptVersion.findFirst({
        where: { id, project: { userId: user.id } },
    });
    if (!prompt) return notFound('Prompt');

    // One statement, so there is never a moment with no live version or with two
    await prisma.$executeRaw`
        UPDATE "PromptVersion" SET "isActive" = ("id" = ${id})
        WHERE "projectId" = ${prompt.projectId} AND "name" = ${prompt.name}`;
    return NextResponse.json({ ok: true });
}
