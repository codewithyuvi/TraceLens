import type Redis from 'ioredis';
import { createLogger } from '@llm-obs/db';

// Fixed-window request counter, held in memory, so each ingest-api process counts separately.
// Used alone when there is no Redis, and as the fallback while Redis cannot be reached.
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

// Where shared counters live: adds one to a key's count in its current window, and says how
// many requests the window holds and how long until it ends
export interface CounterStore {
    hit(key: string, windowMs: number): Promise<{ count: number; resetMs: number }>;
}

// One step in Redis, so two servers counting at the same moment cannot miss each other. The
// first request starts the window; Redis deletes the key when it ends.
const HIT = `
local count = redis.call('INCR', KEYS[1])
local ttl = redis.call('PTTL', KEYS[1])
if ttl < 0 then
    redis.call('PEXPIRE', KEYS[1], ARGV[1])
    ttl = tonumber(ARGV[1])
end
return {count, ttl}`;

export function redisStore(redis: Redis): CounterStore {
    return {
        async hit(key, windowMs) {
            const [count, resetMs] = (await redis.eval(HIT, 1, key, windowMs)) as [number, number];
            return { count, resetMs };
        },
    };
}

const log = createLogger('ingest-api');

// Counts requests in the shared store, so every ingest server enforces one limit together.
// If the store fails, counts in this process instead and says so, so ingest keeps working.
export function createSharedRateLimiter(opts: {
    name: string;
    limit: number;
    windowMs?: number;
    store?: CounterStore | null;
    warn?: (message: string) => void;
    now?: () => number;
}) {
    const windowMs = opts.windowMs ?? 60_000;
    const warn = opts.warn ?? ((message: string) => log.warn(message));
    const local = createRateLimiter(opts.limit, windowMs, opts.now);
    let failing = false;

    return async (key: string): Promise<number> => {
        if (!opts.store) return local(key);
        try {
            const { count, resetMs } = await opts.store.hit(`tracelens:rate:${opts.name}:${key}`, windowMs);
            if (failing) {
                failing = false;
                warn(`[ingest-api] Redis is back: ${opts.name} rate limits are shared again`);
            }
            return count > opts.limit ? Math.max(1, Math.ceil(resetMs / 1000)) : 0;
        } catch (err) {
            if (!failing) {
                failing = true;
                warn(
                    `[ingest-api] Redis is unreachable (${(err as Error).message}): counting ${opts.name} rate limits ` +
                        'in this process only until it is back'
                );
            }
            return local(key);
        }
    };
}
