import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/utils/db";
import logger from "@/lib/utils/logger";
import { acquireLock } from "@/lib/cache/cache";
import { sendAdminAlert } from "@/lib/services/notification.service";
import { creditWallet } from "@/lib/wallet/wallet.service";
import { depositIdempotencyKey } from "@/lib/services/payment.service";
import { money } from "@/lib/utils/money";

/**
 * Funds that reached the bank account are only "safe" once they reach the
 * wallet transaction ledger, so the scan also heals deposits that were marked
 * VERIFIED without a matching credit. The bug that produced them is fixed in
 * `processPaymentWebhook`, but rows written before the fix still exist — and
 * this sweep is what makes a future regression recoverable instead of silent.
 */

/** An in-flight order older than this has money held and nobody working on it. */
export const DEFAULT_STUCK_ORDER_MINUTES = 10;

/** Bounded batches: the sweep must never turn into an unbounded table scan. */
const MAX_ORDERS_PER_SCAN = 50;
const MAX_DEPOSITS_PER_SCAN = 50;
/** How far back a verified deposit is still worth re-crediting. */
const DEPOSIT_LOOKBACK_DAYS = 30;
/**
 * A stuck order keeps being stuck until a human acts, so reminding too often
 * only trains the admin to ignore the mailbox. At most 4 alerts per order/day.
 */
const ALERT_REPEAT_MINUTES = 6 * 60;

const IN_FLIGHT_STATUSES = ["PROCESSING", "RECONCILIATION"] as const;

export interface ReconciliationSummary {
  stuckOrders: number;
  alertedOrders: number;
  uncreditedDeposits: number;
  creditedDeposits: number;
  failedDeposits: number;
  stuckOrderMinutes: number;
}

export function stuckOrderMinutes(): number {
  const fromEnv = Number(process.env.ORDER_STUCK_MINUTES);
  return Number.isFinite(fromEnv) && fromEnv > 0
    ? Math.round(fromEnv)
    : DEFAULT_STUCK_ORDER_MINUTES;
}

/**
 * Flags orders that are still PROCESSING / RECONCILIATION long after the
 * supplier call should have finished. Nothing is refunded or retried blindly:
 * an unknown supplier outcome must be resolved by a human.
 */
export async function alertStuckOrders(): Promise<{
  scanned: number;
  alerted: number;
}> {
  const minutes = stuckOrderMinutes();
  const cutoff = new Date(Date.now() - minutes * 60_000);

  const orders = await prisma.order.findMany({
    where: {
      status: { in: [...IN_FLIGHT_STATUSES] },
      updatedAt: { lt: cutoff },
    },
    orderBy: { updatedAt: "asc" },
    take: MAX_ORDERS_PER_SCAN,
    select: {
      id: true,
      orderCode: true,
      status: true,
      totalAmount: true,
      updatedAt: true,
      product: { select: { name: true } },
      user: { select: { email: true } },
      reservation: { select: { amount: true, status: true } },
    },
  });

  let alerted = 0;
  const bucket = Math.floor(Date.now() / (ALERT_REPEAT_MINUTES * 60_000));

  for (const order of orders) {
    const stuckForMinutes = Math.round(
      (Date.now() - order.updatedAt.getTime()) / 60_000,
    );
    const held = order.reservation
      ? `${money(order.reservation.amount.toString())}đ (${order.reservation.status})`
      : "không tìm thấy bản ghi giữ tiền";

    const result = await sendAdminAlert({
      type: "ORDER_RECONCILIATION",
      subject: `[CẢNH BÁO] Đơn ${order.orderCode} kẹt ở ${order.status} hơn ${stuckForMinutes} phút`,
      body: [
        "Kính gửi Admin,",
        "",
        `Đơn hàng ${order.orderCode} vẫn đang ở trạng thái ${order.status} sau ${stuckForMinutes} phút.`,
        `Khách hàng: ${order.user.email}`,
        `Sản phẩm: ${order.product.name}`,
        `Giá trị đơn: ${money(order.totalAmount.toString())}đ`,
        `Tiền đang giữ: ${held}`,
        "",
        "Đơn hàng ở trạng thái này có thể do nhà cung cấp trả kết quả không xác định. Vui lòng kiểm tra",
        "lịch sử giao dịch tại nhà cung cấp trước khi chốt tiền hoặc hoàn tiền cho khách.",
        "",
        "Trân trọng,",
        "Hệ thống",
      ].join("\n"),
      dedupeKey: `order-recon-${order.id}-${bucket}`,
    });

    if (result.status === "SENT") alerted += 1;
  }

  return { scanned: orders.length, alerted };
}

/**
 * Credits verified deposits that never produced a wallet ledger row.
 *
 * The credit goes through the same idempotency key the webhook uses, so a run
 * that races a webhook (or another worker) cannot pay the customer twice.
 */
export async function creditUncreditedDeposits(): Promise<{
  scanned: number;
  credited: number;
  failed: number;
}> {
  const cutoff = new Date(
    Date.now() - DEPOSIT_LOOKBACK_DAYS * 24 * 60 * 60 * 1000,
  );

  const deposits = await prisma.$queryRaw<
    Array<{
      id: string;
      userId: string;
      paymentCode: string;
      amount: Prisma.Decimal;
      receivedAmount: Prisma.Decimal | null;
    }>
  >`
    SELECT pt.id, pt."userId", pt."paymentCode", pt.amount, pt."receivedAmount"
    FROM "PaymentTransaction" pt
    WHERE pt.status = 'VERIFIED'
      AND pt."verifiedAt" >= ${cutoff}
      AND NOT EXISTS (
        SELECT 1 FROM "WalletTransaction" wt
        WHERE wt."referenceId" = pt.id
          AND wt."transactionType" = 'DEPOSIT'
      )
    ORDER BY pt."verifiedAt" ASC
    LIMIT ${MAX_DEPOSITS_PER_SCAN}
  `;

  let credited = 0;
  let failed = 0;

  for (const deposit of deposits) {
    try {
      await creditWallet({
        userId: deposit.userId,
        amount: deposit.receivedAmount ?? deposit.amount,
        transactionType: "DEPOSIT",
        referenceId: deposit.id,
        idempotencyKey: depositIdempotencyKey(deposit.id),
        description: `Bù tiền nạp VietQR (${deposit.paymentCode}) — đối soát tự động`,
      });
      credited += 1;
      logger.warn(
        { paymentTransactionId: deposit.id, paymentCode: deposit.paymentCode },
        "Reconciliation credited a verified deposit that had no wallet transaction",
      );
    } catch (err) {
      failed += 1;
      logger.error(
        { err, paymentTransactionId: deposit.id },
        "Reconciliation could not credit a verified deposit",
      );
    }
  }

  return { scanned: deposits.length, credited, failed };
}

export async function runReconciliation(): Promise<ReconciliationSummary> {
  const orders = await alertStuckOrders();
  const deposits = await creditUncreditedDeposits();

  const summary: ReconciliationSummary = {
    stuckOrders: orders.scanned,
    alertedOrders: orders.alerted,
    uncreditedDeposits: deposits.scanned,
    creditedDeposits: deposits.credited,
    failedDeposits: deposits.failed,
    stuckOrderMinutes: stuckOrderMinutes(),
  };

  if (
    summary.stuckOrders ||
    summary.uncreditedDeposits ||
    summary.failedDeposits
  ) {
    logger.warn({ summary }, "Order/deposit reconciliation scan finished");
  }

  return summary;
}

/**
 * Runs the sweep at most once per interval across every instance.
 *
 * The lock is deliberately NOT released: its TTL is the throttle window, so the
 * 30s worker tick does not become a 30s reconciliation scan (and a 30s mail
 * check) on every process.
 */
export async function runReconciliationThrottled(
  intervalSeconds = 300,
): Promise<{ ran: boolean; summary?: ReconciliationSummary }> {
  try {
    const token = await acquireLock("order-reconciliation", intervalSeconds);
    if (!token) return { ran: false };

    const summary = await runReconciliation();
    return { ran: true, summary };
  } catch (err) {
    logger.error({ err }, "Order reconciliation scan failed");
    return { ran: false };
  }
}
