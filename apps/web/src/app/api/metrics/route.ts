import { metrics } from '@/lib/metrics';

export const dynamic = 'force-dynamic';

// Numbers for Prometheus (docs/monitoring.md). The HTTPS proxy does not pass /api/metrics on, so
// only Prometheus, inside the server, reads it.
export async function GET() {
    return new Response(await metrics.registry.metrics(), {
        headers: { 'Content-Type': metrics.registry.contentType, 'Cache-Control': 'no-store' },
    });
}
