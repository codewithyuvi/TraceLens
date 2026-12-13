import crypto from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@llm-obs/db';
import { getCurrentUser, unauthorized } from '@/lib/auth';

export async function GET() {
    const user = await getCurrentUser();
    if (!user) return unauthorized();

    const projects = await prisma.project.findMany({
        where: { userId: user.id },
        include: { apiKeys: true },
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

    const key = `tl_${crypto.randomBytes(16).toString('hex')}`;
    const project = await prisma.project.create({
        data: {
            name: name.trim(),
            userId: user.id,
            apiKeys: {
                create: { name: 'Default Key', key },
            },
        },
        include: { apiKeys: true },
    });

    return NextResponse.json({ project }, { status: 201 });
}