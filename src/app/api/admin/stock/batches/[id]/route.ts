import { NextRequest } from "next/server";
import { requireApiAdmin } from "@/lib/auth/guards";
import { successResponse } from "@/lib/utils/response";
import { apiRouteWithParams } from "@/lib/utils/route";
import { deleteBatchStockItems } from "@/lib/services/stock.service";

export const DELETE = apiRouteWithParams<{ id: string }>(
  async (request: NextRequest, { params }) => {
    const admin = await requireApiAdmin(request);
    const { id } = await params;

    const result = await deleteBatchStockItems(id, admin.id);

    return successResponse(
      result,
      `Đã xoá ${result.deleted.toLocaleString("vi-VN")} tài khoản của lần nhập`,
    );
  },
);
