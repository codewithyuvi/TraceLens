import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@llm-obs/db';
import { runEvaluation } from '@/lib/evaluator';

export async function GET() {
    const evalRuns = await prisma.evalRun.findMany({
        include: {
            promptVersion: true,
            dataset: true,
            results: { include: { item: true } },
        },
        orderBy: { createdAt: 'desc' },
        take: 20,
    });
    return NextResponse.json({ evalRuns });
}

export async function POST(req: NextRequest) {
    try {
        const { projectId, datasetId, promptVersionId, commitSha } =
            (await req.json()) as {
                projectId?: string;
                datasetId?: string;
                promptVersionId?: string;
                commitSha?: string;
            };

        if (!projectId || !datasetId || !promptVersionId) {
            return NextResponse.json(
                { error: 'projectId, datasetId, and promptVersionId are required' },
                { status: 400 }
            );
        }

        const evalRun = await runEvaluation({
            projectId,
            datasetId,
            promptVersionId,
            commitSha,
        });

        return NextResponse.json({ evalRun }, { status: 201 });
    } catch (err) {
        console.error('[api/evals] Error:', err);
        return NextResponse.json({ error: 'Evaluation failed' }, { status: 500 });
    }
}

