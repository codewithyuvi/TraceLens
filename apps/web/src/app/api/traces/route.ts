import { NextRequest, NextResponse } from 'next/server';
import { getTraces } from '@/lib/clickhouse';
import { getCurrentUser, getOwnedProjectIds, unauthorized } from '@/lib/auth';

export async function GET(req: NextRequest) {
    try {
        const user = await getCurrentUser();
        if (!user) return unauthorized();

        const params = req.nextUrl.searchParams;
        const text = (name: string) => params.get(name)?.trim() || undefined;
        const status = text('status');
        const hours = Number(text('hours'));

        const owned = await getOwnedProjectIds(user.id);
        const project = text('project');
        const page = await getTraces(project ? owned.filter((id) => id === project) : owned, {
            search: text('q'),
            status: status === 'ok' || status === 'error' ? status : undefined,
            hours: Number.isInteger(hours) && hours > 0 && hours <= 24 * 365 ? hours : undefined,
            user: params.get('user') || undefined,
            session: params.get('session') || undefined,
            tag: params.get('tag') || undefined,
            before: text('before'),
        });
        return NextResponse.json(page);
    } catch (err) {
        console.error('[api/traces] Error:', err);
        return NextResponse.json({ error: 'Failed to fetch traces' }, { status: 500 });
    }
}