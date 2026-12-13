import { NextRequest, NextResponse } from 'next/server';
import { getTraceById } from '@/lib/clickhouse';
import { getCurrentUser, getOwnedProjectIds, unauthorized } from '@/lib/auth';

export async function GET(
  _req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const user = await getCurrentUser();
    if (!user) return unauthorized();
    const { id } = await context.params;
    const data = await getTraceById(await getOwnedProjectIds(user.id), id);
    if (!data.trace) {
      return NextResponse.json({ error: 'Trace not found' }, { status: 404 });
    }
    return NextResponse.json(data);
  } catch (err) {
    console.error('[api/traces/[id]] Error:', err);
    return NextResponse.json({ error: 'Failed to fetch trace' }, { status: 500 });
  }
}
