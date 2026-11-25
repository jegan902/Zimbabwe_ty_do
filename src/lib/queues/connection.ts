import type { ConnectionOptions } from "bullmq";

/**
 * BullMQ connection options.
 *
 * BullMQ owns blocking connections, so it requires `maxRetriesPerRequest: null`;
 * the shared app client (src/lib/utils/redis.ts) deliberately uses a small retry
 * budget and cannot be reused here. Passing plain options (instead of an ioredis
 * instance) lets BullMQ create and duplicate its own connections.
 */

function redisUrl(): string {
  return process.env.REDIS_URL || "redis://localhost:6379";
}

export function queueConnection(): ConnectionOptions {
  const url = new URL(redisUrl());
  const dbSegment = url.pathname.replace(/^\//, "");

  return {
    host: url.hostname,
    port: Number(url.port || 6379),
    username: url.username ? decodeURIComponent(url.username) : undefined,
    password: url.password ? decodeURIComponent(url.password) : undefined,
    db: dbSegment ? Number(dbSegment) : undefined,
    tls: url.protocol === "rediss:" ? {} : undefined,
    maxRetriesPerRequest: null,
  };
}
