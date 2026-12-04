import { NextRequest } from "next/server";
import { requireApiAdmin } from "@/lib/auth/guards";
import { successResponse } from "@/lib/utils/response";
import { apiRouteWithParams } from "@/lib/utils/route";
import { AuthorizationError } from "@/lib/utils/errors";
import { isSuperAdmin } from "@/lib/types/auth";
import { revealStockItem } from "@/lib/services/stock.service";

/**
 * Plaintext credentials are only visible to a SUPERADMIN, and every reveal is
 * written to `AuditLog` so "who looked at this account" is answerable.
 */
export const POST = apiRouteWithParams<{ id: string }>(
  async (request: NextRequest, { params }) => {
    const admin = await requireApiAdmin(request);
    if (!isSuperAdmin(admin)) {
      throw new AuthorizationError(
        "Chỉ quản trị cấp cao mới được xem nội dung tài khoản",
      );
    }

    const { id } = await params;
    const result = await revealStockItem(id, admin.id);

    return successResponse(result);
  },
);
