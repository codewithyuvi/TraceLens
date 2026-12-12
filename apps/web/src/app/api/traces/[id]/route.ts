import { NextRequest, NextResponse } from 'next/server';
import { getTraceById } from '@/lib/clickhouse';

export async function GET(
    _req: NextRequest,
    context: { params: Promise<{ id: string }> }
) {
    try {
        const { id } = await context.params;
        const data = await getTraceById(id);
        if (!data.trace) {
            return NextResponse.json({ error: 'Trace not found' }, { status: 404 });
        }
        return NextResponse.json(data);
    } catch (err) {
        console.error('[api/traces/[id]] Error:', err);
        return NextResponse.json({ error: 'Failed to fetch trace' }, { status: 500 });
    }
} import { NextRequest, NextResponse } from 'next/server';
import { getTraceById } from '@/lib/clickhouse';

export async function GET(
    _req: NextRequest,
    context: { params: Promise<{ id: string }> }
) {
    try {
        const { id } = await context.params;
        const data = await getTraceById(id);
        if (!data.trace) {
            return NextResponse.json({ error: 'Trace not found' }, { status: 404 });
        }
        return NextResponse.json(data);
    } catch (err) {
        console.error('[api/traces/[id]] Error:', err);
        return NextResponse.json({ error: 'Failed to fetch trace' }, { status: 500 });
    }
}