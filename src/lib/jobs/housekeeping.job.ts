import { prisma } from "@/lib/utils/db";
import logger from "@/lib/utils/logger";
import { acquireLock } from "@/lib/cache/cache";
import { reconcileStockCounts } from "@/lib/services/stock.service";

/**
 * Time-based cleanup for records nobody owns.
 *
 * Two different problems:
 *  - A deposit intent that is never paid stays PENDING forever. It is not money,
 *    but it pollutes the payment records and makes "waiting for transfer" look
 *    like an open obligation.
 *  - Provider logs, sync logs and processed webhooks grow without bound. There is
 *    no reader for a 6-month-old API dump, but there is a table that never stops
 *    growing.
 */

export const DEFAULT_LOG_RETENTION_DAYS = 30;
export const DEFAULT_SYNC_LOG_RETENTION_DAYS = 90;
export const DEFAULT_WEBHOOK_RETENTION_DAYS = 180;

const DAY_MS = 24 * 60 * 60 * 1000;

export interface HousekeepingSummary {
  expiredDeposits: number;
  deletedApiLogs: number;
  deletedWebhooks: number;
  deletedSyncLogs: number;
}

function daysFromEnv(envKey: string, fallback: number): number {
  const fromEnv = Number(process.env[envKey]);
  return Number.isFinite(fromEnv) && fromEnv >= 1
    ? Math.round(fromEnv)
    : fallback;
}

export function logRetentionDays(): number {
  return daysFromEnv("LOG_RETENTION_DAYS", DEFAULT_LOG_RETENTION_DAYS);
}

export function syncLogRetentionDays(): number {
  return daysFromEnv(
    "SYNC_LOG_RETENTION_DAYS",
    DEFAULT_SYNC_LOG_RETENTION_DAYS,
  );
}

export function webhookRetentionDays(): number {
  return daysFromEnv(
    "PAYMENT_WEBHOOK_RETENTION_DAYS",
    DEFAULT_WEBHOOK_RETENTION_DAYS,
  );
}

/**
 * Closes deposit intents whose payment window has passed.
 *
 * The status is EXPIRED (not CANCELLED): nobody cancelled anything, the transfer
 * simply never arrived. Money that lands afterwards is still credited by the
 * webhook — the ledger follows the bank, not the intent.
 */
export async function expireStaleDeposits(): Promise<number> {
  const result = await prisma.paymentTransaction.updateMany({
    where: {
      status: "PENDING",
      expiresAt: { lt: new Date() },
    },
    data: {
      status: "EXPIRED",
      failureReason: "Hết hạn thời gian chuyển khoản (tự động)",
    },
  });

  if (result.count > 0) {
    logger.info({ count: result.count }, "Expired unpaid deposit intents");
  }

  return result.count;
}

export async function purgeOldLogs(): Promise<
  Pick<
    HousekeepingSummary,
    "deletedApiLogs" | "deletedWebhooks" | "deletedSyncLogs"
  >
> {
  const apiLogCutoff = new Date(Date.now() - logRetentionDays() * DAY_MS);
  const webhookCutoff = new Date(Date.now() - webhookRetentionDays() * DAY_MS);
  const syncLogCutoff = new Date(Date.now() - syncLogRetentionDays() * DAY_MS);

  const [apiLogs, webhooks, syncLogs] = await Promise.all([
    prisma.supplierApiLog.deleteMany({
      where: { createdAt: { lt: apiLogCutoff } },
    }),
    // Only settled webhooks: an unprocessed row is still somebody's pending work.
    prisma.paymentWebhook.deleteMany({
      where: { createdAt: { lt: webhookCutoff }, processed: true },
    }),
    prisma.supplierSyncLog.deleteMany({
      where: {
        startedAt: { lt: syncLogCutoff },
        status: { in: ["SUCCESS", "PARTIAL", "FAILED"] },
      },
    }),
  ]);

  return {
    deletedApiLogs: apiLogs.count,
    deletedWebhooks: webhooks.count,
    deletedSyncLogs: syncLogs.count,
  };
}

export async function runHousekeeping(): Promise<HousekeepingSummary> {
  const expiredDeposits = await expireStaleDeposits();
  const purged = await purgeOldLogs();

  const summary: HousekeepingSummary = { expiredDeposits, ...purged };

  if (
    summary.expiredDeposits ||
    summary.deletedApiLogs ||
    summary.deletedWebhooks ||
    summary.deletedSyncLogs
  ) {
    logger.info({ summary }, "Housekeeping finished");
  }

  return summary;
}

/**
 * Runs at most once per interval across every instance. The lock is not
 * released: its TTL is the throttle window.
 */
export async function runHousekeepingThrottled(
  intervalSeconds = 3600,
): Promise<{ ran: boolean; summary?: HousekeepingSummary }> {
  try {
    const token = await acquireLock("housekeeping", intervalSeconds);
    if (!token) return { ran: false };

    const summary = await runHousekeeping();
    return { ran: true, summary };
  } catch (err) {
    logger.error({ err }, "Housekeeping run failed");
    return { ran: false };
  }
}

/**
 * Re-derives the internal stock counters from the accounts themselves.
 * Its own throttle so a slow recount never delays log retention.
 */
export async function reconcileStockCountersThrottled(
  intervalSeconds = 3600,
): Promise<{ ran: boolean; checked?: number; adjusted?: number }> {
  try {
    const token = await acquireLock("stock-counters", intervalSeconds);
    if (!token) return { ran: false };

    const summary = await reconcileStockCounts();
    return { ran: true, ...summary };
  } catch (err) {
    logger.error({ err }, "Stock counter reconciliation failed");
    return { ran: false };
  }
}
