import { NextRequest, NextResponse } from 'next/server';
import { newApiKey, prisma } from '@llm-obs/db';
import { getCurrentUser, unauthorized } from '@/lib/auth';

// Never send key hashes to the browser
const apiKeys = {
    select: { id: true, name: true, preview: true, createdAt: true, lastUsed: true },
    orderBy: { createdAt: 'asc' },
} as const;

export async function GET() {
    const user = await getCurrentUser();
    if (!user) return unauthorized();

    const projects = await prisma.project.findMany({
        where: { userId: user.id },
        include: { apiKeys },
        orderBy: { createdAt: 'desc' },
    });
    return NextResponse.json({ projects });
}

export async function POST(req: NextRequest) {
    const user = await getCurrentUser();
    if (!user) return unauthorized();

    const { name } = (await req.json()) as { name?: string };
    if (!name?.trim()) {
        return NextResponse.json({ error: 'Project name is required' }, { status: 400 });
    }

    const { key, keyHash, preview } = newApiKey();
    const project = await prisma.project.create({
        data: {
            name: name.trim(),
            userId: user.id,
            apiKeys: {
                create: { name: 'Default Key', keyHash, preview },
            },
        },
        include: { apiKeys },
    });

    // The only time the full key is ever sent
    return NextResponse.json({ project, key }, { status: 201 });
}