import { NextRequest, NextResponse } from 'next/server';
import { getTraceById } from '@/lib/clickhouse';
import { getCurrentUser, getOwnedProjectIds, unauthorized } from '@/lib/auth';
import { costOf, getPrices } from '@/lib/pricing';
import { log } from '@/lib/log';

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

    const prices = await getPrices(user.id);
    const usage = data.observations.map((o) => ({
      ...o,
      unsplit_tokens: o.prompt_tokens + o.completion_tokens === 0 ? o.total_tokens : 0,
    }));
    return NextResponse.json({
      trace: { ...data.trace, spend: costOf(usage, prices) },
      observations: data.observations.map((o, i) => ({ ...o, spend: costOf([usage[i]], prices) })),
    });
  } catch (err) {
    await log.error('Could not load a trace', { err });
    return NextResponse.json({ error: 'Failed to fetch trace' }, { status: 500 });
  }
}
