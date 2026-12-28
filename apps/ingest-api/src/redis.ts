import Redis from 'ioredis';

// Connects to Redis when REDIS_URL is set; returns null otherwise. Commands fail fast instead of
// waiting while Redis is down, so a request is never held up: the rate limiter then counts in
// this process. The client keeps reconnecting in the background.
export function connectRedis(url = process.env.REDIS_URL) {
    if (!url) return null;
    const redis = new Redis(url, {
        enableOfflineQueue: false,
        maxRetriesPerRequest: 0,
        commandTimeout: 250,
        connectTimeout: 2_000,
        retryStrategy: (attempt) => Math.min(attempt * 250, 2_000),
    });
    // Connection errors are reported once by the rate limiter, not on every retry
    redis.on('error', () => {});
    return redis;
}

export function redisState(redis: Redis | null) {
    if (!redis) return 'not set';
    return redis.status === 'ready' ? 'ok' : 'unreachable';
}
