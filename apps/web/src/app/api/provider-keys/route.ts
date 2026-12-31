import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@llm-obs/db';
import { getCurrentUser, unauthorized } from '@/lib/auth';
import { saveProviderKey } from '@/lib/provider-keys';
import { isProviderId, PROVIDERS } from '@/lib/providers';
import { log } from '@/lib/log';

// Which keys are saved. The keys themselves never go to the browser.
export async function GET() {
    const user = await getCurrentUser();
    if (!user) return unauthorized();

    const keys = await prisma.providerKey.findMany({
        where: { userId: user.id },
        select: { provider: true, lastFour: true },
    });
    return NextResponse.json({ keys });
}

// Save a key, after checking that the provider accepts it
export async function PUT(req: NextRequest) {
    const user = await getCurrentUser();
    if (!user) return unauthorized();

    const body = (await req.json()) as { provider?: string; key?: string };
    const key = typeof body.key === 'string' ? body.key.trim() : '';
    if (!isProviderId(body.provider) || !/^[\x21-\x7e]{20,500}$/.test(key)) {
        return NextResponse.json({ error: 'This does not look like an API key.' }, { status: 400 });
    }

    const { name, baseUrl } = PROVIDERS[body.provider];
    try {
        const res = await fetch(`${baseUrl}/models`, {
            headers: { Authorization: `Bearer ${key}` },
            signal: AbortSignal.timeout(15_000),
        });
        // Other errors can come from a working key, such as one that may not list models
        if (res.status === 400 || res.status === 401) {
            return NextResponse.json({ error: `${name} did not accept this key.` }, { status: 400 });
        }
    } catch {
        return NextResponse.json({ error: `Could not reach ${name} to check the key. Try again.` }, { status: 502 });
    }

    try {
        await saveProviderKey(user.id, body.provider, key);
        return NextResponse.json({ ok: true });
    } catch (err) {
        await log.error('Could not save a provider key', { err });
        return NextResponse.json({ error: 'The server could not save the key.' }, { status: 500 });
    }
}

export async function DELETE(req: NextRequest) {
    const user = await getCurrentUser();
    if (!user) return unauthorized();

    const provider = req.nextUrl.searchParams.get('provider') ?? '';
    await prisma.providerKey.deleteMany({ where: { userId: user.id, provider } });
    return NextResponse.json({ ok: true });
}
