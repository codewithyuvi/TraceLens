// Health checks for Docker and load balancers. Each app answers 200 when everything it needs
// responds, and 503 when something does not, naming which. A check that takes too long counts
// as not responding, so a stuck database cannot make the health check hang.

export type DependencyState = 'ok' | 'unreachable';

export async function probe(check: () => Promise<unknown>, timeoutMs = 2000): Promise<DependencyState> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('timed out')), timeoutMs);
    });
    try {
        // A check may answer false instead of throwing, as ClickHouse's ping does
        return (await Promise.race([check(), timeout])) === false ? 'unreachable' : 'ok';
    } catch {
        return 'unreachable';
    } finally {
        clearTimeout(timer);
    }
}

// The answer every health endpoint gives: { status, service, <dependency>: 'ok' | ... }
export function healthReport(service: string, checks: Record<string, string>) {
    const ok = Object.values(checks).every((state) => state === 'ok');
    return { code: ok ? 200 : 503, body: { status: ok ? 'ok' : 'down', service, ...checks } };
}
