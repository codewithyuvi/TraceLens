import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@llm-obs/db';
import { getCurrentUser, notFound, unauthorized } from '@/lib/auth';

export async function GET(req: NextRequest) {
    const user = await getCurrentUser();
    if (!user) return unauthorized();

    const projectId = req.nextUrl.searchParams.get('projectId') || undefined;
    const prompts = await prisma.promptVersion.findMany({
        where: { projectId, project: { userId: user.id } },
        orderBy: [{ name: 'asc' }, { version: 'desc' }],
    });
    return NextResponse.json({ prompts });
}

export async function POST(req: NextRequest) {
    const user = await getCurrentUser();
    if (!user) return unauthorized();

    const { projectId, name, template, model } = (await req.json()) as {
        projectId?: string;
        name?: string;
        template?: string;
        model?: string;
    };

    if (!projectId || !name?.trim() || !template?.trim()) {
        return NextResponse.json(
            { error: 'projectId, name, and template are required' },
            { status: 400 }
        );
    }

    const project = await prisma.project.findFirst({
        where: { id: projectId, userId: user.id },
    });
    if (!project) return notFound('Project');

    // Auto-increment version number for this prompt name
    const latest = await prisma.promptVersion.findFirst({
        where: { projectId, name: name.trim() },
        orderBy: { version: 'desc' },
    });

    const prompt = await prisma.promptVersion.create({
        data: {
            projectId,
            name: name.trim(),
            version: (latest?.version ?? 0) + 1,
            template: template.trim(),
            model: model?.trim() || 'gpt-4o-mini',
            // Later versions go live only when the user says so
            isActive: !latest,
        },
    });

    return NextResponse.json({ prompt }, { status: 201 });
}