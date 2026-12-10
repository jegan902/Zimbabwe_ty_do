import { EventEmitter } from "node:events";
import { randomUUID } from "node:crypto";
import Redis from "ioredis";
import { redis } from "@/lib/utils/redis";

/**
 * Realtime fan-out.
 *
 * The emitter below only reaches SSE connections held by *this* process. Events
 * are therefore also published to a Redis channel and each process relays the
 * events of the other processes into its own emitter, so a customer connected to
 * instance A still sees an order update produced on instance B.
 *
 * Redis is optional: when `REDIS_URL` is unset or the server is down, publishing
 * degrades to the old single-process behaviour and nothing else breaks.
 */

const BUS_CHANNEL = "realtime:events";
/** Identifies this process so the bridge can drop its own echoed events. */
const INSTANCE_ID = randomUUID();

export type RealtimeEvent =
  | {
      type: "product.updated";
      productId: string;
      payload?: Record<string, unknown>;
    }
  | {
      type: "product.synced";
      supplierId: string;
      payload?: Record<string, unknown>;
    }
  | {
      type: "order.updated";
      orderId: string;
      userId: string;
      payload?: Record<string, unknown>;
    }
  | {
      type: "wallet.updated";
      userId: string;
      payload?: Record<string, unknown>;
    }
  | {
      type: "supplier.balance";
      supplierId: string;
      payload?: Record<string, unknown>;
    }
  | {
      type: "sync.status";
      supplierId: string;
      payload?: Record<string, unknown>;
    }
  // A finished "Kiểm tra số dư" run. Run-level, so no supplierId: the payload
  // carries the run id and its counters.
  | { type: "balance.check.finished"; payload?: Record<string, unknown> };

export class RealtimeBus {
  private emitter = new EventEmitter();

  constructor() {
    // Many storefront visitors can hold an SSE connection at once.
    this.emitter.setMaxListeners(0);
  }

  publish(event: RealtimeEvent): void {
    this.publishLocal(event);
    publishToRedis(event);
  }

  /**
   * Local fan-out only. The Redis bridge uses this for events that arrived from
   * another instance — they must never be published again.
   */
  publishLocal(event: RealtimeEvent): void {
    this.emitter.emit("event", event);
  }

  subscribe(listener: (event: RealtimeEvent) => void): () => void {
    startRedisBridge(this);
    this.emitter.on("event", listener);
    return () => this.emitter.off("event", listener);
  }

  /** Events are only sent to listeners allowed to see them. */
  static visibleTo(
    event: RealtimeEvent,
    userId: string | null,
    isAdmin: boolean,
  ): boolean {
    switch (event.type) {
      case "order.updated":
      case "wallet.updated":
        return isAdmin || event.userId === userId;
      case "product.updated":
      case "product.synced":
        return true;
      case "supplier.balance":
      case "balance.check.finished":
      case "sync.status":
        return isAdmin;
      default:
        return false;
    }
  }
}

const globalForBus = globalThis as unknown as {
  realtimeBus?: RealtimeBus;
  realtimeBridgeStarted?: boolean;
  realtimeSubscriber?: Redis;
};

// Cached in every environment, not just dev: Next bundles server code into
// several chunks, and two `RealtimeBus` instances in one process would mean the
// services publish into an emitter nobody is listening to.
export const realtimeBus = globalForBus.realtimeBus ?? new RealtimeBus();
globalForBus.realtimeBus = realtimeBus;

export interface BusMessage {
  origin: string;
  event: RealtimeEvent;
}

export function encodeBusMessage(event: RealtimeEvent): string {
  return JSON.stringify({ origin: INSTANCE_ID, event } satisfies BusMessage);
}

/**
 * Parses a Redis payload. Anything malformed is dropped instead of thrown: a
 * bad message must not take down the SSE connection of every visitor.
 */
export function decodeBusMessage(raw: string): BusMessage | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return null;
    const { origin, event } = parsed as { origin?: unknown; event?: unknown };
    if (typeof origin !== "string" || !origin) return null;
    if (!event || typeof event !== "object") return null;
    if (typeof (event as { type?: unknown }).type !== "string") return null;
    return { origin, event: event as RealtimeEvent };
  } catch {
    return null;
  }
}

function publishToRedis(event: RealtimeEvent): void {
  // No Redis configured → single-process deployments stay exactly as before.
  if (!process.env.REDIS_URL) return;
  try {
    void redis.publish(BUS_CHANNEL, encodeBusMessage(event)).catch(() => {
      // Realtime is best-effort; the database is the source of truth.
    });
  } catch {
    // Ignored for the same reason.
  }
}

/**
 * One subscriber per process, started lazily by the first `subscribe()` call so
 * builds and one-off scripts never open a second connection.
 */
function startRedisBridge(bus: RealtimeBus): void {
  if (!process.env.REDIS_URL || globalForBus.realtimeBridgeStarted) return;
  globalForBus.realtimeBridgeStarted = true;

  const subscriber = new Redis(process.env.REDIS_URL, {
    lazyConnect: true,
    // A subscriber has no request/response cycle to time out, and it has to
    // survive a Redis restart — hence no retry cap.
    maxRetriesPerRequest: null,
    retryStrategy: (attempt) => Math.min(attempt * 500, 10_000),
  });
  globalForBus.realtimeSubscriber = subscriber;

  subscriber.on("error", () => {
    // Reconnects are handled by retryStrategy; logging here would spam on outage.
  });

  // `ready` fires on every successful (re)connect; ioredis restores the
  // subscription itself, this makes a cold start work too.
  subscriber.on("ready", () => {
    void subscriber.subscribe(BUS_CHANNEL).catch(() => undefined);
  });

  subscriber.on("message", (_channel: string, raw: string) => {
    const message = decodeBusMessage(raw);
    if (!message || message.origin === INSTANCE_ID) return;
    try {
      bus.publishLocal(message.event);
    } catch {
      // A single bad listener must not break the bridge.
    }
  });

  void subscriber.connect().catch(() => {
    // retryStrategy keeps trying; until then realtime is local-only.
  });
}

/**
 * Fire-and-forget publish. A realtime notification must never make a financial
 * transaction fail, so publishing is always best-effort.
 */
export function pushEvent(event: RealtimeEvent): void {
  try {
    realtimeBus.publish(event);
  } catch {
    // Swallowed on purpose: UI notifications are not part of the ledger.
  }
}
