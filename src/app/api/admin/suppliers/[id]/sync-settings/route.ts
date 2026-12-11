import { NextRequest } from "next/server";
import { requireApiAdmin } from "@/lib/auth/guards";
import { prisma } from "@/lib/utils/db";
import { successResponse } from "@/lib/utils/response";
import { apiRouteWithParams } from "@/lib/utils/route";
import {
  ConflictError,
  NotFoundError,
  ValidationError,
} from "@/lib/utils/errors";
import {
  DEFAULT_SYNC_INTERVAL,
  normalizeSyncInterval,
} from "@/lib/jobs/sync-settings";
import {
  SUPPLIER_LOCKED_NOTICE,
  isSupplierLocked,
} from "@/lib/suppliers/supplier-state";

export const GET = apiRouteWithParams<{ id: string }>(
  async (request: NextRequest, { params }) => {
    await requireApiAdmin(request);
    const { id } = await params;

    const supplier = await prisma.supplier.findUnique({
      where: { id },
      select: { status: true },
    });
    if (!supplier) throw new NotFoundError("Không tìm thấy nhà cung cấp");

    const settings = await prisma.supplierSyncSettings.findUnique({
      where: { supplierId: id },
    });

    const base = settings ?? {
      supplierId: id,
      syncInterval: DEFAULT_SYNC_INTERVAL,
      isAutoSyncEnabled: true,
      nextSyncAt: null,
    };

    // A locked supplier is out of the scheduler, so report the effective state:
    // echoing `isAutoSyncEnabled: true` plus a countdown would promise runs that
    // never happen. The stored flag is kept and applies again after unlocking.
    const paused = isSupplierLocked(supplier.status);

    return successResponse({
      ...base,
      isAutoSyncEnabled: paused ? false : base.isAutoSyncEnabled,
      nextSyncAt: paused ? null : base.nextSyncAt,
      autoSyncPaused: paused,
      supplierStatus: supplier.status,
    });
  },
);

export const PUT = apiRouteWithParams<{ id: string }>(
  async (request: NextRequest, { params }) => {
    await requireApiAdmin(request);
    const { id } = await params;

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      throw new ValidationError("Body phải là JSON hợp lệ");
    }

    const { syncInterval, isAutoSyncEnabled } =
      (body as {
        syncInterval?: number;
        isAutoSyncEnabled?: boolean;
      }) || {};

    const supplier = await prisma.supplier.findUnique({ where: { id } });
    if (!supplier) throw new NotFoundError("Không tìm thấy nhà cung cấp");
    if (isSupplierLocked(supplier.status)) {
      throw new ConflictError(
        `${SUPPLIER_LOCKED_NOTICE} trước khi đổi cấu hình đồng bộ`,
      );
    }

    // Fields the caller omits keep their stored value instead of snapping back to
    // the default: toggling auto-sync alone must not reset a 15-minute schedule.
    const existing = await prisma.supplierSyncSettings.findUnique({
      where: { supplierId: id },
    });

    const interval =
      syncInterval !== undefined
        ? normalizeSyncInterval(syncInterval)
        : (existing?.syncInterval ?? DEFAULT_SYNC_INTERVAL);
    const autoSync =
      isAutoSyncEnabled !== undefined
        ? Boolean(isAutoSyncEnabled)
        : (existing?.isAutoSyncEnabled ?? true);

    // Only restart the countdown when something actually changed. Pressing "Lưu"
    // twice would otherwise keep pushing the next run forward, which makes a
    // 5-minute schedule look like it never fires.
    const intervalChanged = interval !== existing?.syncInterval;
    const autoSyncChanged = autoSync !== existing?.isAutoSyncEnabled;

    let nextSyncAt: Date | null = null;
    if (autoSync) {
      const keepSchedule =
        !!existing &&
        !intervalChanged &&
        !autoSyncChanged &&
        !!existing.nextSyncAt;
      nextSyncAt = keepSchedule
        ? existing.nextSyncAt
        : new Date(Date.now() + interval * 1000);
    }

    const updated = await prisma.supplierSyncSettings.upsert({
      where: { supplierId: id },
      create: {
        supplierId: id,
        syncInterval: interval,
        isAutoSyncEnabled: autoSync,
        nextSyncAt,
      },
      update: {
        syncInterval: interval,
        isAutoSyncEnabled: autoSync,
        nextSyncAt,
      },
    });

    return successResponse(
      updated,
      "Cập nhật cài đặt đồng bộ tự động thành công",
    );
  },
);
