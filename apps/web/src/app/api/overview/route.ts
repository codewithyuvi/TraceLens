import { NextRequest, NextResponse } from 'next/server';
import { getOverview } from '@/lib/clickhouse';
import { getCurrentUser, getOwnedProjectIds, unauthorized } from '@/lib/auth';
import { costOf, getPrices } from '@/lib/pricing';
import { log } from '@/lib/log';

// Days are cut at midnight in the reader's own time zone
function timeZone(value: string | null) {
    try {
        return new Intl.DateTimeFormat('en', { timeZone: value || 'UTC' }).resolvedOptions().timeZone;
    } catch {
        return 'UTC';
    }
}

export async function GET(req: NextRequest) {
    try {
        const user = await getCurrentUser();
        if (!user) return unauthorized();

        const params = req.nextUrl.searchParams;
        const days = [1, 7, 30].find((d) => String(d) === params.get('days')) ?? 7;
        const project = params.get('project');
        const owned = await getOwnedProjectIds(user.id);
        const [{ traces, usage }, prices] = await Promise.all([
            getOverview(
                project ? owned.filter((id) => id === project) : owned,
                days,
                timeZone(params.get('tz'))
            ),
            getPrices(user.id),
        ]);

        const buckets = [...new Set([...traces, ...usage].map((row) => row.bucket))].map((bucket) => {
            const row = traces.find((t) => t.bucket === bucket);
            return {
                bucket,
                requests: row?.requests ?? 0,
                errors: row?.errors ?? 0,
                cost: costOf(usage.filter((u) => u.bucket === bucket), prices)?.cost ?? 0,
            };
        });

        const models = [...new Set(usage.map((u) => u.model))]
            .map((model) => {
                const rows = usage.filter((u) => u.model === model);
                const sum = (pick: (row: (typeof rows)[number]) => number) =>
                    rows.reduce((total, row) => total + pick(row), 0);
                return {
                    model,
                    calls: sum((u) => u.calls),
                    tokens: sum((u) => u.prompt_tokens + u.completion_tokens + u.unsplit_tokens),
                    ...costOf(rows, prices),
                };
            })
            .sort((a, b) => (b.cost ?? 0) - (a.cost ?? 0) || b.tokens - a.tokens);

        const requests = traces.reduce((sum, t) => sum + t.requests, 0);
        const latency = traces.reduce((sum, t) => sum + t.latency_ms, 0);
        return NextResponse.json({
            requests,
            errors: traces.reduce((sum, t) => sum + t.errors, 0),
            averageMs: requests > 0 ? latency / requests : null,
            spend: costOf(usage, prices),
            buckets,
            models,
        });
    } catch (err) {
        await log.error('Could not load the overview', { err });
        return NextResponse.json({ error: 'Failed to load the overview' }, { status: 500 });
    }
}
