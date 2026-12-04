import Redis from "ioredis";

const globalForRedis = globalThis as unknown as { redis?: Redis };

export const redis =
  globalForRedis.redis ||
  new Redis(process.env.REDIS_URL || "redis://localhost:6379", {
    maxRetriesPerRequest: 1,
    retryStrategy(times) {
      if (times > 3) return null;
      return Math.min(times * 100, 1000);
    },
    lazyConnect: true,
    enableOfflineQueue: true,
  });

redis.on("error", () => {
  // Silent fallback when Redis server is offline during build or dev
});

// Cache in EVERY environment, not just dev: Next bundles server code into several
// chunks, so this module can be evaluated more than once per process. Each copy
// would otherwise open its own Redis connection (and its own retry loop).
globalForRedis.redis = redis;

export default redis;
