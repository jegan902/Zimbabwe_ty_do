import { afterAll, describe, expect, it } from "vitest";
import Redis from "ioredis";

/**
 * Integration checks for the two Redis-backed realtime pieces. They need a real
 * Redis (docker-compose provides one on 6379); when it is not reachable the whole
 * suite is skipped so `npm test` still works on a laptop without Redis.
 */

const REDIS_URL = process.env.REDIS_URL || "redis://localhost:6379";
process.env.REDIS_URL ??= REDIS_URL;

const { realtimeBus } = await import("@/lib/realtime/bus");
const { acquireStreamQuotas } = await import("@/lib/realtime/stream-quota");

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function redisReachable(): Promise<boolean> {
  const probe = new Redis(REDIS_URL, {
    lazyConnect: true,
    maxRetriesPerRequest: 1,
    retryStrategy: () => null,
    connectTimeout: 700,
  });
  probe.on("error", () => undefined);
  try {
    await probe.connect();
    await probe.ping();
    return true;
  } catch {
    return false;
  } finally {
    probe.disconnect();
  }
}

const available = await redisReachable();

function makeClient(): Redis {
  const client = new Redis(REDIS_URL, { maxRetriesPerRequest: 2 });
  client.on("error", () => undefined);
  return client;
}

const clients: Redis[] = [];
afterAll(() => {
  clients.forEach((client) => client.disconnect());
});

describe.skipIf(!available)("realtime Redis bridge", () => {
  it("relays a foreign instance's event exactly once and never echoes its own", async () => {
    const seen: Array<{ type: string }> = [];
    const publisher = makeClient();
    clients.push(publisher);

    const unsubscribe = realtimeBus.subscribe((event) => seen.push(event));
    await sleep(500); // let the bridge connect and subscribe

    await publisher.publish(
      "realtime:events",
      JSON.stringify({
        origin: "another-instance",
        event: { type: "product.synced", supplierId: "s1" },
      }),
    );
    await sleep(300);

    const remoteSeen: string[] = [];
    const watcher = makeClient();
    clients.push(watcher);
    await watcher.subscribe("realtime:events");
    watcher.on("message", (_channel, message) => remoteSeen.push(message));

    realtimeBus.publish({
      type: "wallet.updated",
      userId: "u1",
      payload: { availableBalance: "1" },
    });
    await sleep(400);
    unsubscribe();

    // The event from the other instance reached this process once.
    expect(
      seen.filter((event) => event.type === "product.synced"),
    ).toHaveLength(1);
    // Own event: local listeners get it once (no echo), remote instances would
    // receive exactly one copy from the channel.
    expect(
      seen.filter((event) => event.type === "wallet.updated"),
    ).toHaveLength(1);
    expect(remoteSeen).toHaveLength(1);
    expect(JSON.parse(remoteSeen[0]).origin).toBeTruthy();
  }, 15_000);
});

describe.skipIf(!available)("SSE stream quota on Redis", () => {
  it("caps at the limit, refreshes the TTL and clears on release", async () => {
    const quota = [{ key: `user:quota-${Date.now()}`, limit: 1 }];
    const redisKey = `sse:streams:${quota[0].key}`;
    const client = makeClient();
    clients.push(client);

    const first = await acquireStreamQuotas(quota);
    expect(first).not.toBeNull();

    // A second tab for the same client is refused, not counted twice.
    expect(await acquireStreamQuotas(quota)).toBeNull();

    first!.touch();
    await sleep(50);
    const ttl = await client.ttl(redisKey);
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(300);

    first!.release();
    await sleep(100);
    expect(await client.exists(redisKey)).toBe(0);

    // Nothing is left behind: the same client can connect again.
    const third = await acquireStreamQuotas(quota);
    expect(third).not.toBeNull();
    third!.release();
    await sleep(100);
    expect(await client.exists(redisKey)).toBe(0);
  }, 15_000);
});
