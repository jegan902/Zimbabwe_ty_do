import { NextRequest } from "next/server";
import { requireApiAdmin } from "@/lib/auth/guards";
import { prisma } from "@/lib/utils/db";
import { encryptSecret } from "@/lib/suppliers/http";
import { getAdapter, hasAdapter } from "@/lib/suppliers/registry";
import { successResponse } from "@/lib/utils/response";
import { apiRouteWithParams } from "@/lib/utils/route";
import { NotFoundError, ValidationError } from "@/lib/utils/errors";
import {
  recomputeSupplierAvailability,
  resetSupplierOverrides,
} from "@/lib/services/supplier.service";
import { requestImmediateSync } from "@/lib/jobs/sync-settings";
import { pushEvent } from "@/lib/realtime/bus";

export const PUT = apiRouteWithParams<{ id: string }>(
  async (request: NextRequest, { params }) => {
    await requireApiAdmin(request);
    const { id } = await params;

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      throw new ValidationError("Body phải là JSON");
    }

    const {
      apiKey,
      baseUrl,
      profitValue,
      status,
      adapterKey,
      name,
      resetOverrides,
    } =
      (body as {
        apiKey?: string;
        baseUrl?: string;
        profitValue?: number;
        status?: "ACTIVE" | "INACTIVE" | "SUSPENDED";
        adapterKey?: string;
        name?: string;
        resetOverrides?: boolean;
      }) || {};

    const existing = await prisma.supplier.findUnique({
      where: { id },
    });
    if (!existing) {
      throw new NotFoundError("Không tìm thấy nhà cung cấp");
    }

    const updateData: any = {};
    if (name && name.trim()) {
      updateData.name = name.trim();
    }
    if (apiKey && apiKey.trim()) {
      updateData.apiKey = encryptSecret(apiKey.trim());
    }
    if (baseUrl && baseUrl.trim()) {
      updateData.baseUrl = baseUrl.trim();
    }
    if (profitValue !== undefined && profitValue !== null) {
      updateData.profitValue = profitValue;
    }
    if (status && status !== existing.status) {
      updateData.status = status;
    }
    if (adapterKey && adapterKey.trim()) {
      const key = adapterKey.trim();
      if (!hasAdapter(key)) {
        throw new ValidationError(`Adapter "${key}" không tồn tại`);
      }
      const adapter = getAdapter(key);
      updateData.adapterKey = key;
      updateData.supportsBalanceApi = adapter.supportsBalance;
      updateData.supportsStock = adapter.supportsStock;
      updateData.supportsWebhook = adapter.supportsWebhook;
    }

    const updated = await prisma.supplier.update({
      where: { id },
      data: updateData,
    });

    let overrides = { released: 0, products: 0 };

    if (status && status !== existing.status) {
      // Products follow the switch immediately instead of waiting for the next
      // catalogue sync. Unlocking is the only branch that can also release the
      // admin's own "Ẩn" / "Tạm ngưng" decisions, and only when asked to.
      const unlocking = existing.status !== "ACTIVE" && status === "ACTIVE";
      if (unlocking && resetOverrides) {
        overrides = await resetSupplierOverrides(id);
      } else {
        await recomputeSupplierAvailability(id);
      }
      // "Ngừng bán" vẫn được đồng bộ, nên chỉ ngừng đẩy lịch khi bị khoá;
      // còn lại cho chạy ngay ở tick kế tiếp để giá/tồn khớp nguồn cung.
      if (status !== "SUSPENDED") {
        await requestImmediateSync(id);
      }

      pushEvent({
        type: "product.synced",
        supplierId: id,
        payload: {
          message:
            status === "SUSPENDED"
              ? "Nhà cung cấp đã bị khoá, sản phẩm ngừng bán và ngừng đồng bộ"
              : status === "ACTIVE"
                ? resetOverrides && unlocking
                  ? "Đã mở khoá và đặt lại thay đổi thủ công của nhà cung cấp"
                  : "Nhà cung cấp mở lại, sản phẩm đủ nguồn cung tự mở bán"
                : "Nhà cung cấp đã ngừng bán: sản phẩm ngừng bán nhưng vẫn được đồng bộ giá/tồn",
          status,
        },
      });
    }

    return successResponse({
      id: updated.id,
      name: updated.name,
      baseUrl: updated.baseUrl,
      status: updated.status,
      profitValue: updated.profitValue.toString(),
      overrides,
    });
  },
);

export const DELETE = apiRouteWithParams<{ id: string }>(
  async (request: NextRequest, { params }) => {
    await requireApiAdmin(request);
    const { id } = await params;

    const existing = await prisma.supplier.findUnique({
      where: { id },
      include: {
        _count: {
          select: {
            transactions: true,
            products: true,
          },
        },
      },
    });

    if (!existing) {
      throw new NotFoundError("Không tìm thấy nhà cung cấp");
    }

    // If supplier has transactions, soft-delete to preserve accounting integrity
    if (existing._count.transactions > 0) {
      await prisma.supplier.update({
        where: { id },
        data: { status: "INACTIVE" },
      });
      await recomputeSupplierAvailability(id);
      return successResponse(
        { id, action: "DEACTIVATED" },
        "Nhà cung cấp đã có giao dịch phát sinh, chuyển sang trạng thái VÔ HIỆU HÓA để lưu lịch sử kế toán",
      );
    }

    // Safe to delete completely
    await prisma.supplier.delete({ where: { id } });
    return successResponse(
      { id, action: "DELETED" },
      "Đã xóa nhà cung cấp thành công",
    );
  },
);
