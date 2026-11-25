import { NextRequest } from "next/server";
import { requireApiAdmin } from "@/lib/auth/guards";
import { prisma } from "@/lib/utils/db";
import { decryptData } from "@/lib/utils/crypto";
import { releaseFundsTx } from "@/lib/wallet/wallet.service";
import { recordOrderStatus } from "@/lib/services/order-audit";
import { realtimeBus } from "@/lib/realtime/bus";
import { ConflictError, NotFoundError } from "@/lib/utils/errors";
import { successResponse } from "@/lib/utils/response";
import { apiRouteWithParams } from "@/lib/utils/route";

export const GET = apiRouteWithParams<{ id: string }>(
  async (request: NextRequest, { params }) => {
    await requireApiAdmin(request);
    const { id } = await params;

    const order = await prisma.order.findUnique({
      where: { id },
      include: {
        user: { select: { id: true, email: true, fullName: true } },
        product: { select: { id: true, name: true, slug: true, image: true } },
        credentials: { orderBy: { position: "asc" } },
        statusHistories: { orderBy: { changedAt: "desc" } },
        reservation: true,
      },
    });

    if (!order) throw new NotFoundError("Đơn hàng");

    // Decrypt credentials safely if present
    const decryptedCredentials = order.credentials.map((c) => {
      let plain = "";
      try {
        plain = decryptData(c.encryptedData);
      } catch {
        plain = "[Không thể giải mã]";
      }
      return {
        id: c.id,
        position: c.position,
        data: plain,
        createdAt: c.createdAt,
      };
    });

    // Find supplier info
    let supplierName = order.supplierId;
    const supplier = await prisma.supplier.findUnique({
      where: { id: order.supplierId },
      select: { name: true },
    });
    if (supplier) supplierName = supplier.name;

    return successResponse({
      order: {
        id: order.id,
        orderCode: order.orderCode,
        user: order.user,
        product: order.product,
        supplierId: order.supplierId,
        supplierName,
        supplierProductId: order.supplierProductId,
        quantity: order.quantity,
        supplierCost: order.supplierCost.toString(),
        sellingPrice: order.sellingPrice.toString(),
        totalCost: order.totalCost.toString(),
        totalAmount: order.totalAmount.toString(),
        profit: order.profit.toString(),
        deliveredQuantity: order.deliveredQuantity,
        capturedAmount: order.capturedAmount.toString(),
        refundedAmount: order.refundedAmount.toString(),
        supplierTransId: order.supplierTransId,
        supplierOrderRef: order.supplierOrderRef,
        couponCode: order.couponCode,
        status: order.status,
        errorCode: order.errorCode,
        errorDetails: order.errorDetails,
        reconciliationNote: order.reconciliationNote,
        createdAt: order.createdAt,
        updatedAt: order.updatedAt,
        completedAt: order.completedAt,
        credentials: decryptedCredentials,
        statusHistories: order.statusHistories.map((h) => ({
          id: h.id,
          statusFrom: h.statusFrom,
          statusTo: h.statusTo,
          reason: h.reason,
          actorId: h.actorId,
          changedAt: h.changedAt,
        })),
        hasActiveReservation: order.reservation?.status === "RESERVED",
      },
    });
  },
);

export const DELETE = apiRouteWithParams<{ id: string }>(
  async (request: NextRequest, { params }) => {
    const admin = await requireApiAdmin(request);
    const { id } = await params;

    const order = await prisma.order.findUnique({
      where: { id },
      include: { reservation: true },
    });

    if (!order) throw new NotFoundError("Đơn hàng");

    if (order.status === "VOIDED") {
      return successResponse(
        { id, action: "VOIDED" },
        `Đơn hàng ${order.orderCode} đã được vô hiệu hóa trước đó`,
      );
    }

    // A settled order is a receipt: the credentials were delivered and the money
    // was taken. Deleting it (or voiding it) would erase the only proof of what
    // the customer received.
    if (order.status === "SUCCESS" || order.status === "PARTIALLY_FULFILLED") {
      throw new ConflictError(
        "Đơn hàng đã giao và chốt tiền nên phải được giữ lại làm chứng từ. Hãy hoàn tiền cho khách thay vì vô hiệu hóa đơn.",
      );
    }

    const reason = `Vô hiệu hóa đơn hàng bởi admin ${admin.email}`;
    // Stock is only still held when the reservation was never released; a FAILED
    // order already gave its units back, and restoring twice invents inventory.
    const holdsStock = order.reservation?.status === "RESERVED";

    await prisma.$transaction(async (tx) => {
      if (holdsStock) {
        await releaseFundsTx(tx, {
          userId: order.userId,
          orderId: order.id,
          reason,
        });

        if (order.reservation?.status === "RESERVED") {
          await tx.$executeRaw`
          UPDATE "Product"
          SET stock = stock + ${order.quantity}, "updatedAt" = NOW()
          WHERE id = ${order.productId} AND stock IS NOT NULL
        `;
        }
      }

      await tx.order.update({
        where: { id: order.id },
        data: { status: "VOIDED" },
      });

      await recordOrderStatus(tx, {
        orderId: order.id,
        from: order.status,
        to: "VOIDED",
        reason,
        actorId: admin.id,
      });
    });

    // The row is kept, so the audit entry can point at a document that still exists.
    await prisma.auditLog.create({
      data: {
        userId: admin.id,
        action: "VOID_ORDER",
        entityType: "ORDER",
        entityId: order.id,
        changes: JSON.stringify({
          orderCode: order.orderCode,
          totalAmount: order.totalAmount.toString(),
          statusFrom: order.status,
          statusTo: "VOIDED",
          releasedFunds: holdsStock,
        }),
        metadata: JSON.stringify({
          adminEmail: admin.email,
          voidedOrderCode: order.orderCode,
        }),
      },
    });

    realtimeBus.publish({
      type: "order.updated",
      orderId: order.id,
      userId: order.userId,
      payload: { status: "VOIDED", orderCode: order.orderCode },
    });

    return successResponse(
      { id, action: "VOIDED" },
      `Đã vô hiệu hóa đơn hàng ${order.orderCode}. Đơn hàng, tài khoản đã giao và lịch sử vẫn được lưu lại.`,
    );
  },
);
