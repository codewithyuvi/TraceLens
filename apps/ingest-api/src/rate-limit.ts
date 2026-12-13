// Fixed-window request counter, held in memory (so each ingest-api process counts separately)
export function createRateLimiter(limit: number, windowMs = 60_000, now: () => number = Date.now) {
    const windows = new Map<string, { count: number; resetAt: number }>();
    let nextSweep = now() + windowMs;

    // Returns 0 when the request is allowed, otherwise the seconds until it may retry
    return (key: string): number => {
        const time = now();

        // Forget finished windows so the map cannot grow forever
        if (time >= nextSweep) {
            for (const [k, w] of windows) if (w.resetAt <= time) windows.delete(k);
            nextSweep = time + windowMs;
        }

        let current = windows.get(key);
        if (!current || current.resetAt <= time) {
            current = { count: 0, resetAt: time + windowMs };
            windows.set(key, current);
        }
        if (current.count >= limit) return Math.ceil((current.resetAt - time) / 1000);
        current.count++;
        return 0;
    };
}

export function limitFromEnv(value: string | undefined, fallback: number) {
    const parsed = Number(value);
    return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}
