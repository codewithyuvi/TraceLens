// Passes error reports from the worker to the tracker at SENTRY_DSN (docs/logs.md).
//
// In docker-compose.prod.yml the worker sits on the private network, with no way out to the
// internet, so its Sentry SDK sends reports here instead (SENTRY_TUNNEL). The ingest API can
// reach the internet. Caddy only passes /v1/ to it, so this address is reachable from inside the
// server only, and it forwards only to the tracker in SENTRY_DSN, never to one a report names.

export class TunnelError extends Error {
    constructor(
        message: string,
        readonly status: number
    ) {
        super(message);
    }
}

// Where Sentry's SDKs send reports for a DSN: https://host/api/<project>/envelope/. A DSN such as
// https://key@host/path/42 has the project id last, after any path the tracker is served under.
export function envelopeUrl(dsn: string) {
    const url = new URL(dsn);
    const parts = url.pathname.split('/').filter(Boolean);
    const project = parts.pop();
    if (!project) throw new Error('SENTRY_DSN has no project id');
    return `${url.protocol}//${url.host}${parts.length ? `/${parts.join('/')}` : ''}/api/${project}/envelope/`;
}

// The same tracker and project, whatever the DSN's key
const sameTracker = (a: URL, b: URL) => a.protocol === b.protocol && a.host === b.host && a.pathname.replace(/\/$/, '') === b.pathname.replace(/\/$/, '');

// Checks that a report is for the tracker in SENTRY_DSN, then sends it on.
// Returns the tracker's status code.
export async function forwardEnvelope(body: Buffer, configuredDsn: string | undefined, send: typeof fetch = fetch) {
    if (!configuredDsn) throw new TunnelError('Error tracking is off: SENTRY_DSN is not set', 404);
    // A report starts with a line of JSON naming the DSN it's for
    const firstLine = body.subarray(0, Math.max(0, body.indexOf(0x0a)) || body.length).toString('utf8');
    let named: URL;
    try {
        named = new URL(JSON.parse(firstLine).dsn);
    } catch {
        throw new TunnelError('Not an error report', 400);
    }
    if (!sameTracker(named, new URL(configuredDsn))) throw new TunnelError('The report is for another tracker', 403);

    const res = await send(envelopeUrl(configuredDsn), {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-sentry-envelope' },
        body: new Uint8Array(body),
    });
    return res.status;
}
