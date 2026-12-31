// The Node.js part of instrumentation.ts. Kept apart so the edge build, made for the middleware,
// never reaches Prisma or the Sentry SDK.
import { checkSecrets, createLogger, flushErrorReports, startErrorTracking, withRequestId } from '@llm-obs/db';

const log = createLogger('web');

export async function start() {
    // Errors go to the tracker at SENTRY_DSN, if set (docs/logs.md)
    startErrorTracking('web');
    try {
        checkSecrets('web');
    } catch (err) {
        // In production a default database password stops the server
        log.error('Could not start', { err });
        await flushErrorReports();
        process.exit(1);
    }
}

export function reportRequestError(
    err: unknown,
    request: { method: string; headers: Record<string, string | string[] | undefined> },
    context: { routePath: string; routeType: string }
) {
    const id = request.headers['x-request-id'];
    const write = () =>
        log.error('Request failed', {
            err,
            method: request.method,
            // The route's pattern, such as /api/traces/[id], so no ids or search words are sent
            route: context.routePath,
            routeType: context.routeType,
        });
    if (typeof id === 'string') withRequestId(id, write);
    else write();
}
