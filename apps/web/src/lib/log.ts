// The web app's logs (docs/logs.md): JSON lines with the request id the middleware gave the
// request. Errors also go to the tracker at SENTRY_DSN, if set.
import { headers } from 'next/headers';
import { createLogger, withRequestId, type LogFields } from '@llm-obs/db';

const base = createLogger('web');

// The id of the request being handled; none outside a request, such as at start-up
async function requestId() {
    try {
        return (await headers()).get('x-request-id') ?? undefined;
    } catch {
        return undefined;
    }
}

async function write(level: 'info' | 'warn' | 'error', msg: string, fields?: LogFields) {
    const id = await requestId();
    if (id) withRequestId(id, () => base[level](msg, fields));
    else base[level](msg, fields);
}

export const log = {
    info: (msg: string, fields?: LogFields) => write('info', msg, fields),
    warn: (msg: string, fields?: LogFields) => write('warn', msg, fields),
    // Also sends the error to the tracker, with the request id
    error: (msg: string, fields?: LogFields) => write('error', msg, fields),
};
