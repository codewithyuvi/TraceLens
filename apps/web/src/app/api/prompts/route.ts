import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@llm-obs/db';

export async function GET(req: NextRequest) {
    const projectId = req.nextUrl.searchParams.get('projectId') || undefined;
    const prompts = await prisma.promptVersion.findMany({
        where: projectId ? { projectId } : undefined,
        orderBy: [{ name: 'asc' }, { version: 'desc' }],
    });
    return NextResponse.json({ prompts });
}

export async function POST(req: NextRequest) {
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
        },
    });

    return NextResponse.json({ prompt }, { status: 201 });
}