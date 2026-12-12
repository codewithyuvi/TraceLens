import { NextRequest, NextResponse } from 'next/server';
import { getTraces } from '@/lib/clickhouse';

export async function GET(req: NextRequest) {
    try {
        const search = req.nextUrl.searchParams.get('q') || undefined;
        const traces = await getTraces(search);
        return NextResponse.json({ traces });
    } catch (err) {
        console.error('[api/traces] Error:', err);
        return NextResponse.json({ error: 'Failed to fetch traces' }, { status: 500 });
    }
}