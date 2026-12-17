import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@llm-obs/db';
import { getCurrentUser, notFound, unauthorized } from '@/lib/auth';

export async function GET() {
  const user = await getCurrentUser();
  if (!user) return unauthorized();

  const datasets = await prisma.goldenDataset.findMany({
    where: { project: { userId: user.id } },
    include: { items: { orderBy: { createdAt: 'asc' } } },
    orderBy: { createdAt: 'desc' },
  });
  return NextResponse.json({ datasets });
}

export async function POST(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user) return unauthorized();

  const body = (await req.json()) as {
    action?: 'create-dataset' | 'add-item';
    projectId?: string;
    name?: string;
    description?: string;
    datasetId?: string;
    input?: string;
    expectedOutput?: string;
    criteria?: string;
  };

  if (body.action === 'add-item') {
    if (!body.datasetId || !body.input?.trim() || !body.expectedOutput?.trim()) {
      return NextResponse.json(
        { error: 'datasetId, input, and expectedOutput are required' },
        { status: 400 }
      );
    }
    const owned = await prisma.goldenDataset.findFirst({
      where: { id: body.datasetId, project: { userId: user.id } },
    });
    if (!owned) return notFound('Dataset');

    const item = await prisma.goldenDatasetItem.create({
      data: {
        datasetId: body.datasetId,
        input: body.input.trim(),
        expectedOutput: body.expectedOutput.trim(),
        criteria: body.criteria?.trim() || null,
      },
    });
    return NextResponse.json({ item }, { status: 201 });
  }

  if (!body.projectId || !body.name?.trim()) {
    return NextResponse.json(
      { error: 'projectId and name are required' },
      { status: 400 }
    );
  }

  const project = await prisma.project.findFirst({
    where: { id: body.projectId, userId: user.id },
  });
  if (!project) return notFound('Project');

  const dataset = await prisma.goldenDataset.create({
    data: {
      projectId: body.projectId,
      name: body.name.trim(),
      description: body.description?.trim() || null,
    },
    include: { items: true },
  });

  return NextResponse.json({ dataset }, { status: 201 });
}
