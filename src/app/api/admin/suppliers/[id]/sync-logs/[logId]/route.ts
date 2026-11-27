import { NextRequest } from "next/server";
import { requireApiAdmin } from "@/lib/auth/guards";
import { prisma } from "@/lib/utils/db";
import { successResponse } from "@/lib/utils/response";
import { apiRouteWithParams } from "@/lib/utils/route";
import { AppError } from "@/lib/utils/errors";

const PRICE_CHANGE_LIMIT = 200;

export const GET = apiRouteWithParams<{ id: string; logId: string }>(
  async (request: NextRequest, { params }) => {
    await requireApiAdmin(request);
    const { id, logId } = await params;

    const log = await prisma.supplierSyncLog.findFirst({
      where: { id: logId, supplierId: id },
    });
    if (!log) {
      throw new AppError(404, "NOT_FOUND", "Không tìm thấy lần đồng bộ này");
    }

    // Per-SKU trail written by the run itself (new / changed / dropped / failed).
    const items = await prisma.supplierSyncLogItem.findMany({
      where: { logId: log.id },
      orderBy: [{ kind: "asc" }, { createdAt: "asc" }],
      take: 1000,
    });

    // Price history rows recorded during the run window carry the actual
    // before/after numbers that the per-SKU trail only summarises as text.
    const priceChanges = await prisma.productPriceHistory.findMany({
      where: {
        supplierId: id,
        source: "SYNC",
        recordedAt: log.finishedAt
          ? { gte: log.startedAt, lte: log.finishedAt }
          : { gte: log.startedAt },
      },
      orderBy: { recordedAt: "asc" },
      take: PRICE_CHANGE_LIMIT + 1,
      select: {
        id: true,
        supplierCost: true,
        previousCost: true,
        sellingPrice: true,
        previousSellingPrice: true,
        profitRate: true,
        recordedAt: true,
        product: { select: { id: true, name: true, slug: true } },
      },
    });

    return successResponse({
      log,
      items,
      priceChanges: priceChanges.slice(0, PRICE_CHANGE_LIMIT),
      priceChangesTruncated: priceChanges.length > PRICE_CHANGE_LIMIT,
    });
  },
);
