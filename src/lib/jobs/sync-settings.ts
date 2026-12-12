import { prisma } from "@/lib/utils/db";
import { isLocalAdapter } from "@/lib/suppliers/registry";

/** Allowed auto-sync intervals (seconds). */
export const SYNC_INTERVAL_OPTIONS = [60, 300, 900, 1800, 3600] as const;
export const DEFAULT_SYNC_INTERVAL = 300;

export function normalizeSyncInterval(seconds: number): number {
  if (
    SYNC_INTERVAL_OPTIONS.includes(
      seconds as (typeof SYNC_INTERVAL_OPTIONS)[number],
    )
  ) {
    return seconds;
  }
  return DEFAULT_SYNC_INTERVAL;
}

/** Ensure every supplier that is not locked has sync settings (auto on, 5 minutes). */
export async function ensureSupplierSyncSettings(): Promise<void> {
  const suppliers = await prisma.supplier.findMany({
    // "Ngừng bán" vẫn được đồng bộ (không bán thôi), nên chỉ loại nhà cung cấp
    // đang bị khoá khỏi lần tạo cài đặt tự động.
    where: { status: { not: "SUSPENDED" } },
    select: {
      id: true,
      adapterKey: true,
      syncSettings: { select: { id: true } },
    },
  });

  const now = new Date();
  for (const supplier of suppliers) {
    if (supplier.syncSettings) continue;
    await prisma.supplierSyncSettings.create({
      data: {
        supplierId: supplier.id,
        syncInterval: DEFAULT_SYNC_INTERVAL,
        // "Kho nội bộ" has nothing to poll; it only recounts when asked.
        isAutoSyncEnabled: !isLocalAdapter(supplier.adapterKey),
        nextSyncAt: isLocalAdapter(supplier.adapterKey) ? null : now,
      },
    });
  }
}

export async function scheduleNextSync(
  supplierId: string,
  intervalSeconds?: number,
) {
  const existing = await prisma.supplierSyncSettings.findUnique({
    where: { supplierId },
  });
  const interval = normalizeSyncInterval(
    intervalSeconds ?? existing?.syncInterval ?? DEFAULT_SYNC_INTERVAL,
  );
  const nextSyncAt = new Date(Date.now() + interval * 1000);

  await prisma.supplierSyncSettings.upsert({
    where: { supplierId },
    create: {
      supplierId,
      syncInterval: interval,
      isAutoSyncEnabled: true,
      nextSyncAt,
    },
    update: {
      syncInterval: interval,
      nextSyncAt,
    },
  });
}

/**
 * Queue a sync for the next worker tick without touching the configured interval
 * or the auto-sync toggle (used after a supplier is re-enabled / un-paused).
 */
export async function requestImmediateSync(supplierId: string): Promise<void> {
  const existing = await prisma.supplierSyncSettings.findUnique({
    where: { supplierId },
    select: { syncInterval: true },
  });
  await prisma.supplierSyncSettings.upsert({
    where: { supplierId },
    create: {
      supplierId,
      syncInterval: existing?.syncInterval ?? DEFAULT_SYNC_INTERVAL,
      isAutoSyncEnabled: true,
      nextSyncAt: new Date(),
    },
    update: { nextSyncAt: new Date() },
  });
}
