import { prisma } from "@/lib/utils/db";
import logger from "@/lib/utils/logger";
import { syncSupplierProducts } from "@/lib/services/supplier.service";
import { isLocalAdapter } from "@/lib/suppliers/registry";
import { withLock } from "@/lib/cache/cache";
import {
  ensureSupplierSyncSettings,
  scheduleNextSync,
} from "@/lib/jobs/sync-settings";
import { recordSyncWorkerHeartbeat } from "@/lib/jobs/worker-heartbeat";
import { runSupplierBalanceAlertsThrottled } from "@/lib/services/notification.service";
import { runSupplierSyncHealthAlertsThrottled } from "@/lib/services/supplier-health.service";
import { runReconciliationThrottled } from "@/lib/services/reconciliation.service";
import {
  runHousekeepingThrottled,
  reconcileStockCountersThrottled,
} from "@/lib/jobs/housekeeping.job";
import { startBalanceRefreshWorker } from "@/lib/jobs/balance-refresh.worker";

export {
  SYNC_INTERVAL_OPTIONS,
  DEFAULT_SYNC_INTERVAL,
  normalizeSyncInterval,
  ensureSupplierSyncSettings,
  scheduleNextSync,
} from "@/lib/jobs/sync-settings";

/**
 * Find suppliers that are not locked with auto-sync due and run sync (with Redis lock).
 */
export async function runDueSupplierSyncs(): Promise<{
  checked: number;
  ran: number;
  skipped: number;
  failed: number;
}> {
  // Proves this process is still ticking, for `GET /api/health`.
  await recordSyncWorkerHeartbeat();
  await ensureSupplierSyncSettings();

  const now = new Date();
  const dueRows = await prisma.supplier.findMany({
    where: {
      // "Ngừng bán" vẫn phải giữ giá/tồn mới, chỉ "Khoá" mới rời pipeline: nên
      // bộ lọc là "không bị khoá" chứ không phải "đang bán".
      status: { not: "SUSPENDED" },
      syncSettings: {
        is: {
          isAutoSyncEnabled: true,
          OR: [{ nextSyncAt: null }, { nextSyncAt: { lte: now } }],
        },
      },
    },
    select: {
      id: true,
      name: true,
      adapterKey: true,
      syncSettings: { select: { syncInterval: true } },
    },
  });

  // "Kho nội bộ" reads this same database, so a timer only burns log rows.
  const due = dueRows.filter(
    (supplier) => !isLocalAdapter(supplier.adapterKey),
  );

  let ran = 0;
  let skipped = 0;
  let failed = 0;

  for (const supplier of due) {
    const lockName = `supplier-sync:${supplier.id}`;
    try {
      const { acquired, result } = await withLock(lockName, 280, async () => {
        const outcome = await syncSupplierProducts(supplier.id, "SCHEDULED");
        await scheduleNextSync(
          supplier.id,
          supplier.syncSettings?.syncInterval,
        );
        return outcome;
      });

      if (!acquired) {
        skipped += 1;
        logger.info(
          { supplierId: supplier.id },
          "Auto-sync skipped: lock held",
        );
        continue;
      }

      ran += 1;
      logger.info(
        {
          supplierId: supplier.id,
          name: supplier.name,
          status: result?.status,
          total: result?.totalProducts,
        },
        "Auto-sync finished",
      );
    } catch (err) {
      failed += 1;
      await scheduleNextSync(
        supplier.id,
        supplier.syncSettings?.syncInterval,
      ).catch(() => undefined);
      logger.error({ err, supplierId: supplier.id }, "Auto-sync failed");
    }
  }

  // Balance alerts run on their own 5-minute throttle and never surface an error,
  // so a mail problem cannot make the catalog sync report a failure.
  await runSupplierBalanceAlertsThrottled();
  // Same throttle pattern: warns when a supplier keeps failing or silently
  // stopped refreshing, which no balance check can detect.
  await runSupplierSyncHealthAlertsThrottled();
  // Orders stuck in PROCESSING/RECONCILIATION hold customer money and have no
  // other owner; verified deposits without a wallet credit are healed here too.
  // A failing sweep must not fail the catalog tick either.
  await runReconciliationThrottled();
  // Unpaid deposit intents would otherwise stay PENDING forever, and provider
  // logs would grow without bound. Throttled to once per hour.
  await runHousekeepingThrottled();
  // Own stock counters are derived from the uploaded accounts; a crashed import
  // or a settled order must not leave the storefront selling phantom units.
  await reconcileStockCountersThrottled();

  return { checked: due.length, ran, skipped, failed };
}

// Dev reloads (and Next's separate module graphs for instrumentation vs. route
// handlers) can evaluate this module more than once. Keeping the timer on
// globalThis — same trick as the Prisma/Redis clients — stops a second timer from
// being started for the same process.
const globalForSync = globalThis as unknown as {
  supplierSyncTimer?: NodeJS.Timeout;
};

export function initInProcessSyncWorker(intervalMs = 30_000) {
  if (globalForSync.supplierSyncTimer) return;
  logger.info("[AutoSync] In-process supplier sync worker started");

  // Consume the "Kiểm tra số dư" queue in this process too, so a plain
  // `npm run dev` can run an admin balance check without a second terminal.
  // BullMQ hands each job to exactly one consumer, so running this next to
  // `npm run worker:sync` is safe.
  startBalanceRefreshWorker();

  // Initial check after 3 seconds
  setTimeout(() => {
    runDueSupplierSyncs().catch((err) =>
      logger.error({ err }, "Initial in-process supplier sync check failed"),
    );
  }, 3_000);

  globalForSync.supplierSyncTimer = setInterval(async () => {
    try {
      const summary = await runDueSupplierSyncs();
      if (summary.ran > 0) {
        logger.info(
          { summary },
          `[AutoSync] Completed auto-sync for ${summary.ran} due suppliers`,
        );
      }
    } catch (err) {
      logger.error({ err }, "[AutoSync] In-process supplier sync tick failed");
    }
  }, intervalMs);
}
