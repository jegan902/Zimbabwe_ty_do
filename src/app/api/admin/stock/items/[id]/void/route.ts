import { NextRequest } from "next/server";
import { requireApiAdmin } from "@/lib/auth/guards";
import { successResponse } from "@/lib/utils/response";
import { apiRouteWithParams } from "@/lib/utils/route";
import { voidStockItem } from "@/lib/services/stock.service";

export const POST = apiRouteWithParams<{ id: string }>(
  async (request: NextRequest, { params }) => {
    const admin = await requireApiAdmin(request);
    const { id } = await params;

    const result = await voidStockItem(id, admin.id);

    return successResponse(result, "Đã huỷ tài khoản khỏi kho");
  },
);
