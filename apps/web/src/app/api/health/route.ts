import { NextResponse } from 'next/server';
import { healthReport, prisma, probe } from '@llm-obs/db';
import { clickhouse } from '@/lib/clickhouse';

export const dynamic = 'force-dynamic';

// For Docker and load balancers: 200 when the web app can reach Postgres and ClickHouse, 503 when not
export async function GET() {
    const [postgres, clickhouseState] = await Promise.all([
        probe(() => prisma.$queryRaw`SELECT 1`),
        probe(async () => (await clickhouse.ping()).success),
    ]);
    const { code, body } = healthReport('web', { postgres, clickhouse: clickhouseState });
    return NextResponse.json(body, { status: code, headers: { 'Cache-Control': 'no-store' } });
}
