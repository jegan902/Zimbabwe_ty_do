import type { OrderStatus } from "@prisma/client";
import { prisma } from "@/lib/utils/db";
import { creditWalletTx } from "@/lib/wallet/wallet.service";
import { recordOrderStatus, toHistoryReason } from "@/lib/services/order-audit";
import { computeRefund } from "@/lib/services/order-refund";
import { d, money } from "@/lib/utils/money";
import { NotFoundError } from "@/lib/utils/errors";
import { pushEvent } from "@/lib/realtime/bus";

export interface RefundOrderAsAdminParams {
  orderId: string;
  /** Amount to credit; omitted means "everything that is left". */
  amount?: string | number | null;
  reason?: string;
  actor: { id: string; email: string };
  /**
   * Already normalised and scoped to the order. Unique per refund attempt, so a
   * double click or a network retry returns the first refund instead of paying
   * the customer twice.
   */
  idempotencyKey: string;
}

export interface RefundOrderAsAdminResult {
  userId: string;
  orderCode: string;
  status: OrderStatus;
  amount: string;
  capturedAmount: string;
  refundedAmount: string;
  availableBalance: string;
  /** True when the retry token had already produced this refund. */
  alreadyProcessed: boolean;
}

/**
 * Credits a settled order back to the customer wallet.
 *
 * One transaction covers the ledger row, the order counters, the status history
 * and the audit entry: money must never move without the documents that explain
 * it, and the order must never claim a refund the wallet did not receive.
 */
export async function refundOrderAsAdmin(
  params: RefundOrderAsAdminParams,
): Promise<RefundOrderAsAdminResult> {
  const reason = toHistoryReason(params.reason);

  const result = await prisma.$transaction(async (tx) => {
    // Locking the order row is what stops two admins from both reading the same
    // refundedAmount and each refunding the remaining balance.
    const locked = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM "Order" WHERE id = ${params.orderId} FOR UPDATE
    `;
    if (locked.length === 0) throw new NotFoundError("Đơn hàng");

    const order = await tx.order.findUniqueOrThrow({
      where: { id: params.orderId },
    });

    // The ledger row is the proof this refund already happened. Answering with
    // it keeps the customer's balance and the order counters unchanged.
    const applied = await tx.walletTransaction.findUnique({
      where: { idempotencyKey: params.idempotencyKey },
    });

    if (applied) {
      const wallet = await tx.wallet.findUnique({
        where: { userId: order.userId },
      });
      const available = wallet
        ? d(wallet.balance.toString()).minus(wallet.reservedBalance.toString())
        : d(0);

      return {
        userId: order.userId,
        orderCode: order.orderCode,
        status: order.status,
        amount: money(applied.amount.toString()),
        capturedAmount: money(order.capturedAmount.toString()),
        refundedAmount: money(order.refundedAmount.toString()),
        availableBalance: money(available),
        alreadyProcessed: true,
      };
    }

    const refund = computeRefund(order, params.amount);

    const snapshot = await creditWalletTx(tx, {
      userId: order.userId,
      amount: refund.amount,
      transactionType: "REFUND",
      referenceId: order.id,
      idempotencyKey: params.idempotencyKey,
      description: reason
        ? `Hoàn tiền đơn ${order.orderCode}: ${reason}`
        : `Hoàn tiền đơn ${order.orderCode} bởi admin ${params.actor.email}`,
    });

    const nextStatus: OrderStatus = refund.fullyRefunded
      ? "REFUNDED"
      : order.status;

    await tx.order.update({
      where: { id: order.id },
      data: { refundedAmount: refund.refundedAmountAfter, status: nextStatus },
    });

    if (nextStatus !== order.status) {
      await recordOrderStatus(tx, {
        orderId: order.id,
        from: order.status,
        to: nextStatus,
        reason: reason ?? `Hoàn ${refund.amount}đ cho khách`,
        actorId: params.actor.id,
      });
    }

    await tx.auditLog.create({
      data: {
        userId: params.actor.id,
        action: "REFUND_ORDER",
        entityType: "ORDER",
        entityId: order.id,
        changes: JSON.stringify({
          orderCode: order.orderCode,
          amount: refund.amount,
          capturedAmount: refund.capturedAmount,
          refundedBefore: refund.refundedAmountBefore,
          refundedAfter: refund.refundedAmountAfter,
          remainingAfter: refund.remainingAfter,
          statusFrom: order.status,
          statusTo: nextStatus,
        }),
        metadata: JSON.stringify({
          adminEmail: params.actor.email,
          reason,
        }),
      },
    });

    return {
      userId: order.userId,
      orderCode: order.orderCode,
      status: nextStatus,
      amount: refund.amount,
      capturedAmount: refund.capturedAmount,
      refundedAmount: refund.refundedAmountAfter,
      availableBalance: snapshot.availableBalance,
      alreadyProcessed: false,
    };
  });

  // A replayed request changed nothing, so it should not make the customer's
  // wallet badge flicker either. Publishing is best-effort by design.
  if (!result.alreadyProcessed) {
    pushEvent({
      type: "wallet.updated",
      userId: result.userId,
      payload: { availableBalance: result.availableBalance },
    });
    pushEvent({
      type: "order.updated",
      orderId: params.orderId,
      userId: result.userId,
      payload: { status: result.status, orderCode: result.orderCode },
    });
  }

  return result;
}
