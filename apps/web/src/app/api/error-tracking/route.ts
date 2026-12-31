import { NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';

// The browser's error tracking settings, read from the server when the page loads rather than
// built into the page, so one Docker image works with any tracker (docs/logs.md).
// A DSN is made to be public: it can only send errors, not read them.
export function GET() {
    const dsn = process.env.SENTRY_DSN?.trim();
    const settings = dsn
        ? {
              dsn,
              environment: process.env.SENTRY_ENVIRONMENT || process.env.NODE_ENV || 'development',
              release: process.env.SENTRY_RELEASE || undefined,
          }
        : {};
    return NextResponse.json(settings, { headers: { 'Cache-Control': 'no-store' } });
}
