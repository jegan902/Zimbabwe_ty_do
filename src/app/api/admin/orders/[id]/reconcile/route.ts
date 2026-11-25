import { NextRequest } from "next/server";
import { requireApiAdmin } from "@/lib/auth/guards";
import { prisma } from "@/lib/utils/db";
import { captureFundsTx, releaseFundsTx } from "@/lib/wallet/wallet.service";
import { decryptData, encryptData } from "@/lib/utils/crypto";
import { recordOrderStatus } from "@/lib/services/order-audit";
import { refreshInternalStock } from "@/lib/services/stock.service";
import {
  ConflictError,
  NotFoundError,
  ValidationError,
} from "@/lib/utils/errors";
import { successResponse } from "@/lib/utils/response";
import { apiRouteWithParams } from "@/lib/utils/route";

export const POST = apiRouteWithParams<{ id: string }>(
  async (request: NextRequest, { params }) => {
    const admin = await requireApiAdmin(request);
    const { id } = await params;

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      throw new ValidationError("Body phải là JSON");
    }

    const { action, credentials, note } =
      (body as {
        action: "FULFILL" | "CANCEL";
        credentials?: string[];
        note?: string;
      }) || {};

    const order = await prisma.order.findUnique({
      where: { id },
    });

    if (!order) throw new NotFoundError("Đơn hàng");
    if (order.status !== "RECONCILIATION" && order.status !== "PROCESSING") {
      throw new ConflictError(
        "Chỉ có thể đối soát đơn hàng ở trạng thái RECONCILIATION hoặc PROCESSING",
      );
    }

    if (action === "FULFILL") {
      // Own stock: the accounts were already taken from the warehouse before the
      // settlement failed, so the admin does not have to re-type them.
      let toDeliver = credentials ?? [];
      if (toDeliver.length === 0) {
        const stockItems = await prisma.productStockItem.findMany({
          where: { orderId: order.id, status: "SOLD" },
          orderBy: { createdAt: "asc" },
          select: { encryptedData: true },
        });
        toDeliver = stockItems
          .map((item) => {
            try {
              return decryptData(item.encryptedData);
            } catch {
              return "";
            }
          })
          .filter(Boolean);
      }

      if (toDeliver.length === 0) {
        throw new ValidationError(
          "Cần nhập thông tin tài khoản để hoàn tất đơn hàng",
        );
      }

      // Capture, credentials and the status change commit together: charging the
      // customer without storing what they paid for (or the reverse) leaves an
      // order that no retry can fix.
      await prisma.$transaction(async (tx) => {
        await captureFundsTx(tx, {
          userId: order.userId,
          orderId: order.id,
          amount: order.totalAmount,
          description: `Đối soát chốt tiền đơn hàng ${order.orderCode} bởi admin`,
        });

        for (let i = 0; i < toDeliver.length; i++) {
          await tx.orderCredential.create({
            data: {
              orderId: order.id,
              position: i + 1,
              encryptedData: encryptData(toDeliver[i]),
            },
          });
        }

        await tx.order.update({
          where: { id: order.id },
          data: {
            status: "SUCCESS",
            deliveredQuantity: toDeliver.length,
            capturedAmount: order.totalAmount,
            reconciliationNote:
              note || `Đối soát hoàn tất bởi admin ${admin.email}`,
            completedAt: new Date(),
          },
        });

        await recordOrderStatus(tx, {
          orderId: order.id,
          from: order.status,
          to: "SUCCESS",
          reason:
            `Đối soát FULFILL: giao ${toDeliver.length} tài khoản và chốt tiền. ${note ?? ""}`.trim(),
          actorId: admin.id,
        });
      });

      return successResponse({
        message: "Đối soát thành công, đã giao đơn hàng cho khách",
      });
    } else if (action === "CANCEL") {
      // Releasing the hold, restoring stock and closing the order commit together,
      // so a cancelled order can never keep the money reserved.
      await prisma.$transaction(async (tx) => {
        await releaseFundsTx(tx, {
          userId: order.userId,
          orderId: order.id,
          reason: note || `Hủy đối soát bởi admin ${admin.email}`,
        });

        await tx.$executeRaw`
        UPDATE "Product"
        SET stock = stock + ${order.quantity}, "updatedAt" = NOW()
        WHERE id = ${order.productId} AND stock IS NOT NULL
      `;

        // The customer never received these accounts, so they go back to the
        // warehouse instead of being lost as "sold".
        await tx.productStockItem.updateMany({
          where: { orderId: order.id, status: "SOLD" },
          data: {
            status: "AVAILABLE",
            orderId: null,
            orderCode: null,
            soldAt: null,
          },
        });

        await tx.order.update({
          where: { id: order.id },
          data: {
            status: "FAILED",
            reconciliationNote:
              note || `Đơn hàng bị hủy khi đối soát bởi admin ${admin.email}`,
          },
        });

        await recordOrderStatus(tx, {
          orderId: order.id,
          from: order.status,
          to: "FAILED",
          reason:
            `Đối soát CANCEL: hoàn tiền và hoàn kho. ${note ?? ""}`.trim(),
          actorId: admin.id,
        });
      });

      await refreshInternalStock(order.productId).catch(() => undefined);

      return successResponse({
        message: "Đã hủy đơn hàng và hoàn tiền lại ví cho khách hàng",
      });
    }

    throw new ValidationError(
      "Hành động không hợp lệ (cần FULFILL hoặc CANCEL)",
    );
  },
);
