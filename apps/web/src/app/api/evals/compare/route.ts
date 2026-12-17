import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@llm-obs/db';
import { getCurrentUser, unauthorized } from '@/lib/auth';

// The latest finished run of each prompt version on one dataset, newest first
export async function GET(req: NextRequest) {
    const user = await getCurrentUser();
    if (!user) return unauthorized();

    const runs = await prisma.evalRun.findMany({
        where: {
            datasetId: req.nextUrl.searchParams.get('datasetId') ?? '',
            project: { userId: user.id },
            status: 'completed',
            // Runs from before evals needed a key have made-up scores
            results: { some: {}, none: { reasoning: { startsWith: 'Simulated judge' } } },
        },
        distinct: ['promptVersionId'],
        orderBy: { createdAt: 'desc' },
        select: {
            promptVersion: { select: { id: true, name: true, version: true, model: true } },
            results: {
                select: {
                    output: true,
                    score: true,
                    reasoning: true,
                    item: { select: { id: true, input: true, createdAt: true } },
                },
                orderBy: { item: { createdAt: 'asc' } },
            },
        },
    });
    return NextResponse.json({ runs });
}
