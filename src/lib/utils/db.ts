import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";

const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error("DATABASE_URL is not set");
}

function positiveNumber(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

/**
 * Connection pool sizing — the first thing that breaks when many people shop at
 * the same moment.
 *
 * Every request borrows a connection, and an interactive transaction keeps one
 * for its whole lifetime. With pg's defaults (`max: 10`, and a connect timeout
 * of 0 = wait forever) the eleventh concurrent request does not fail, it hangs:
 * the browser spins, the platform's request timeout kills it, and the user
 * retries, which adds load on an already saturated pool. So:
 *  - `max`           instances × max must stay below Postgres' max_connections
 *                    (leave ~10 free for psql / migrations / monitoring);
 *  - connect timeout fail fast with a 503 instead of queueing indefinitely;
 *  - idle timeout   release connections after a quiet period so a burst does not
 *                    pin them for the rest of the day.
 */
const poolConfig = {
  connectionString,
  max: positiveNumber(process.env.DATABASE_POOL_MAX, 10),
  connectionTimeoutMillis: positiveNumber(
    process.env.DATABASE_POOL_CONNECT_TIMEOUT_MS,
    10_000,
  ),
  idleTimeoutMillis: positiveNumber(
    process.env.DATABASE_POOL_IDLE_TIMEOUT_MS,
    30_000,
  ),
  application_name: "zimbabwe-storefront",
};

const globalForPrisma = globalThis as unknown as { prisma?: PrismaClient };

export const prisma =
  globalForPrisma.prisma ||
  new PrismaClient({
    adapter: new PrismaPg(poolConfig),
    log:
      process.env.NODE_ENV === "development"
        ? ["query", "error", "warn"]
        : ["error"],
  });

// Cache the client in EVERY environment, not just development. Next bundles
// server code into several chunks, so the same module can be evaluated more than
// once per process; without this anchor each copy would open its own pool and the
// connection budget silently multiplies.
globalForPrisma.prisma = prisma;

export default prisma;
