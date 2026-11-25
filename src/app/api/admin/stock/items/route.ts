import { NextRequest } from "next/server";
import { requireApiAdmin } from "@/lib/auth/guards";
import { successResponse } from "@/lib/utils/response";
import { apiRoute } from "@/lib/utils/route";
import { ValidationError } from "@/lib/utils/errors";
import { listStockBatches, listStockItems } from "@/lib/services/stock.service";
import type { StockItemStatus } from "@prisma/client";

const ALLOWED_STATUSES: Array<StockItemStatus | "ALL"> = [
  "AVAILABLE",
  "SOLD",
  "VOID",
  "ALL",
];

export const GET = apiRoute(async (request: NextRequest) => {
  await requireApiAdmin(request);

  const { searchParams } = new URL(request.url);
  const productId = searchParams.get("productId")?.trim();
  if (!productId) throw new ValidationError("Thiếu productId");

  const statusParam = (searchParams.get("status") || "ALL").toUpperCase() as
    | StockItemStatus
    | "ALL";
  const status = ALLOWED_STATUSES.includes(statusParam) ? statusParam : "ALL";

  const page = parseInt(searchParams.get("page") || "1", 10);
  const limit = parseInt(searchParams.get("limit") || "20", 10);

  const [items, batches] = await Promise.all([
    listStockItems({ productId, status, page, limit }),
    // Enough rows for the "Lịch sử nhập" tab without a second round-trip.
    listStockBatches(productId, 50),
  ]);

  return successResponse({ ...items, batches });
});
