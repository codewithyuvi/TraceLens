import { NextRequest, NextResponse } from 'next/server';
import { getTraces } from '@/lib/clickhouse';
import { getCurrentUser, getOwnedProjectIds, unauthorized } from '@/lib/auth';

export async function GET(req: NextRequest) {
    try {
        const user = await getCurrentUser();
        if (!user) return unauthorized();
        const search = req.nextUrl.searchParams.get('q') || undefined;
        const traces = await getTraces(await getOwnedProjectIds(user.id), search);
        return NextResponse.json({ traces });
    } catch (err) {
        console.error('[api/traces] Error:', err);
        return NextResponse.json({ error: 'Failed to fetch traces' }, { status: 500 });
    }
}