import { NextResponse, type NextRequest } from 'next/server';

// Gives each request an id: Caddy's X-Request-Id, or a new one. The server's logs and error
// reports carry it (src/lib/log.ts), and the answer gives it back, so a user can quote it.
// Anything that doesn't look like an id is replaced, so a client can't fill logs with its own text.
const ID = /^[A-Za-z0-9._:-]{8,128}$/;

export function middleware(req: NextRequest) {
    const given = req.headers.get('x-request-id');
    const requestId = given && ID.test(given) ? given : crypto.randomUUID();
    const headers = new Headers(req.headers);
    headers.set('x-request-id', requestId);
    const res = NextResponse.next({ request: { headers } });
    res.headers.set('X-Request-Id', requestId);
    return res;
}

// Every page and API route; not the built files and images
export const config = { matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'] };
