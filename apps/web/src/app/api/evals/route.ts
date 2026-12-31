import { NextRequest, NextResponse } from 'next/server';
import { hashApiKey, prisma } from '@llm-obs/db';
import { EvalError, runEvaluation } from '@/lib/evaluator';
import { getCurrentUser, getOwnedProjectIds, notFound, unauthorized } from '@/lib/auth';
import { log } from '@/lib/log';

// The dashboard uses a session; the CI script sends a project API key instead
async function allowedProjectIds(req: NextRequest): Promise<string[] | null> {
    const apiKey = req.headers.get('x-api-key');
    if (apiKey) {
        const record = await prisma.apiKey.findUnique({ where: { keyHash: hashApiKey(apiKey) } });
        return record ? [record.projectId] : null;
    }
    const user = await getCurrentUser();
    return user ? getOwnedProjectIds(user.id) : null;
}

export async function GET() {
    const user = await getCurrentUser();
    if (!user) return unauthorized();

    const evalRuns = await prisma.evalRun.findMany({
        where: { project: { userId: user.id } },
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
        const allowed = await allowedProjectIds(req);
        if (!allowed) return unauthorized();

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

        // Dataset and prompt must both belong to the project being evaluated
        if (!allowed.includes(projectId)) return notFound('Project');
        const [dataset, prompt] = await Promise.all([
            prisma.goldenDataset.findFirst({ where: { id: datasetId, projectId } }),
            prisma.promptVersion.findFirst({ where: { id: promptVersionId, projectId } }),
        ]);
        if (!dataset) return notFound('Dataset');
        if (!prompt) return notFound('Prompt version');

        const evalRun = await runEvaluation({
            projectId,
            datasetId,
            promptVersionId,
            commitSha,
        });

        return NextResponse.json({ evalRun }, { status: 201 });
    } catch (err) {
        if (err instanceof EvalError) {
            return NextResponse.json({ error: err.message }, { status: 400 });
        }
        await log.error('Could not run the eval', { err });
        return NextResponse.json({ error: 'Evaluation failed' }, { status: 500 });
    }
}

