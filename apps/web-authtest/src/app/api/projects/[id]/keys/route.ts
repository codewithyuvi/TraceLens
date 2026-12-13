import { NextRequest, NextResponse } from 'next/server';
import { newApiKey, prisma } from '@llm-obs/db';
import { getCurrentUser, notFound, unauthorized } from '@/lib/auth';

// Create another key for a project
export async function POST(_req: NextRequest, context: { params: Promise<{ id: string }> }) {
    const user = await getCurrentUser();
    if (!user) return unauthorized();

    const { id } = await context.params;
    const project = await prisma.project.findFirst({ where: { id, userId: user.id } });
    if (!project) return notFound('Project');

    const { key, keyHash, preview } = newApiKey();
    await prisma.apiKey.create({ data: { projectId: id, name: 'API Key', keyHash, preview } });
    return NextResponse.json({ key }, { status: 201 });
}
