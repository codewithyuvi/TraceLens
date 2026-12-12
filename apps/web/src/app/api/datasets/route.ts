import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@llm-obs/db';

export async function GET() {
  const datasets = await prisma.goldenDataset.findMany({
    include: { items: true },
    orderBy: { createdAt: 'desc' },
  });
  return NextResponse.json({ datasets });
}

export async function POST(req: NextRequest) {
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
