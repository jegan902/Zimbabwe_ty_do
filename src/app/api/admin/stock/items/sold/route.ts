import { NextRequest } from "next/server";
import { requireApiAdmin } from "@/lib/auth/guards";
import { successResponse } from "@/lib/utils/response";
import { apiRoute } from "@/lib/utils/route";
import { ValidationError } from "@/lib/utils/errors";
import { deleteSoldStockItems } from "@/lib/services/stock.service";

export const DELETE = apiRoute(async (request: NextRequest) => {
  const admin = await requireApiAdmin(request);

  const productId = new URL(request.url).searchParams.get("productId")?.trim();
  if (!productId) throw new ValidationError("Thiếu productId");

  const result = await deleteSoldStockItems(productId, admin.id);

  return successResponse(
    result,
    `Đã xoá ${result.deleted.toLocaleString("vi-VN")} tài khoản đã bán`,
  );
});
