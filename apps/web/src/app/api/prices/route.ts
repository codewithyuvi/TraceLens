import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@llm-obs/db';
import { getCurrentUser, unauthorized } from '@/lib/auth';
import { getPrices, modelKey } from '@/lib/pricing';

export async function GET() {
    const user = await getCurrentUser();
    if (!user) return unauthorized();

    const prices = [...(await getPrices(user.id))].map(([model, price]) => ({ model, ...price }));
    return NextResponse.json({ prices });
}

// Set the price of a model
export async function PUT(req: NextRequest) {
    const user = await getCurrentUser();
    if (!user) return unauthorized();

    const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
    const model = typeof body?.model === 'string' ? modelKey(body.model) : '';
    const { input, output } = body ?? {};
    const isPrice = (n: unknown): n is number => typeof n === 'number' && n >= 0 && n <= 1_000_000;
    if (!model || model.length > 200 || !isPrice(input) || !isPrice(output)) {
        return NextResponse.json({ error: 'model, input and output are required' }, { status: 400 });
    }

    await prisma.modelPrice.upsert({
        where: { userId_model: { userId: user.id, model } },
        create: { userId: user.id, model, input, output },
        update: { input, output },
    });
    return NextResponse.json({ ok: true });
}

// Remove the user's own price, which brings back the built-in one if there is one
export async function DELETE(req: NextRequest) {
    const user = await getCurrentUser();
    if (!user) return unauthorized();

    const model = req.nextUrl.searchParams.get('model') ?? '';
    await prisma.modelPrice.deleteMany({ where: { userId: user.id, model } });
    return NextResponse.json({ ok: true });
}
