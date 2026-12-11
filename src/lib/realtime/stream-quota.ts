import { redis } from "@/lib/utils/redis";

/**
 * Per-client SSE stream caps.
 *
 * The counters used to live in a `Map` inside each process, which means the cap
 * was per instance: with N instances behind a load balancer one client could
 * hold N × limit streams. They now live in Redis, so the number a client sees is
 * the real one.
 *
 * Every counter has a TTL that the SSE heartbeat refreshes. If a process dies
 * without releasing, the count disappears on its own instead of blocking the
 * customer forever.
 */

/** Longer than a heartbeat interval, short enough to clean up after a crash. */
export const STREAM_QUOTA_TTL_SECONDS = 300;

const KEY_PREFIX = "sse:streams:";

// Kept as scripts so check-and-increment is one round trip and cannot race with
// another instance doing the same thing.
const ACQUIRE_SCRIPT = `
local current = tonumber(redis.call("GET", KEYS[1]) or "0")
if current >= tonumber(ARGV[1]) then return 0 end
redis.call("INCR", KEYS[1])
redis.call("EXPIRE", KEYS[1], tonumber(ARGV[2]))
return 1
`;

const RELEASE_SCRIPT = `
local current = tonumber(redis.call("GET", KEYS[1]) or "0")
if current <= 1 then
  redis.call("DEL", KEYS[1])
else
  redis.call("DECR", KEYS[1])
end
return 1
`;

const TOUCH_SCRIPT = `
if redis.call("EXISTS", KEYS[1]) == 1 then
  redis.call("EXPIRE", KEYS[1], tonumber(ARGV[1]))
end
return 1
`;

export interface StreamQuota {
  /** Logical bucket, e.g. `user:<id>` or `ip:<addr>`. */
  key: string;
  limit: number;
}

export interface StreamQuotaLease {
  /** Idempotent per lease: the SSE route may call it from both abort and cancel. */
  release: () => void;
  /** Refreshes the counter TTL; called from the heartbeat. */
  touch: () => void;
}

/** Fallback counters, only used while Redis is not ready in this process. */
const localCounts = new Map<string, number>();

function acquireLocal(quotas: StreamQuota[]): StreamQuotaLease | null {
  const acquired: string[] = [];
  for (const quota of quotas) {
    const current = localCounts.get(quota.key) ?? 0;
    if (current >= quota.limit) {
      releaseLocal(acquired);
      return null;
    }
    localCounts.set(quota.key, current + 1);
    acquired.push(quota.key);
  }

  let released = false;
  return {
    release() {
      if (released) return;
      released = true;
      releaseLocal(acquired);
    },
    touch() {
      // Local counters have no TTL: they are removed by `release`.
    },
  };
}

function releaseLocal(keys: string[]): void {
  for (const key of keys) {
    const current = localCounts.get(key) ?? 0;
    if (current <= 1) localCounts.delete(key);
    else localCounts.set(key, current - 1);
  }
}

function streamKey(key: string): string {
  return `${KEY_PREFIX}${key}`;
}

/**
 * Claims one stream per quota entry. Returns `null` when any bucket is already
 * full (the caller answers 429) and releases the buckets it did claim.
 */
export async function acquireStreamQuotas(
  quotas: StreamQuota[],
): Promise<StreamQuotaLease | null> {
  if (quotas.length === 0) {
    return { release() {}, touch() {} };
  }

  // `ready` only: while the shared client is still connecting we count locally
  // rather than make the customer wait on Redis. The first connections after a
  // cold start are capped per process, everything after is capped globally.
  if (redis.status !== "ready" && redis.status !== "wait") {
    try {
      // Restart the shared client if it gave up (retryStrategy returns null after
      // a few attempts); the next request will then hit Redis again.
      void redis.connect().catch(() => undefined);
    } catch {
      // Already connecting/connected and past the ready event: nothing to do.
    }
    return acquireLocal(quotas);
  }

  const acquiredKeys: string[] = [];
  try {
    for (const quota of quotas) {
      const key = streamKey(quota.key);
      const allowed = await redis.eval(
        ACQUIRE_SCRIPT,
        1,
        key,
        quota.limit,
        STREAM_QUOTA_TTL_SECONDS,
      );
      if (Number(allowed) !== 1) {
        await releaseRedis(acquiredKeys);
        return null;
      }
      acquiredKeys.push(key);
    }
  } catch {
    // Redis reachable-but-broken (ACL, wrong DB...): the caps are abuse control,
    // not a money gate, so keep serving with the per-process counter.
    await releaseRedis(acquiredKeys);
    return acquireLocal(quotas);
  }

  let released = false;
  return {
    release() {
      if (released) return;
      released = true;
      void releaseRedis(acquiredKeys);
    },
    touch() {
      for (const key of acquiredKeys) {
        void redis
          .eval(TOUCH_SCRIPT, 1, key, STREAM_QUOTA_TTL_SECONDS)
          .catch(() => {
            // The counter expires if Redis stays down; the client is capped again
            // by whichever instance it reconnects to.
          });
      }
    },
  };
}

async function releaseRedis(keys: string[]): Promise<void> {
  await Promise.all(
    keys.map((key) =>
      redis.eval(RELEASE_SCRIPT, 1, key).catch(() => undefined),
    ),
  );
}
