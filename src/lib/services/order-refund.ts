import { money, roundMoney, type MoneyInput } from "@/lib/utils/money";
import { ConflictError, ValidationError } from "@/lib/utils/errors";

/**
 * Refund rules for settled orders.
 *
 * Kept free of Prisma imports so the arithmetic that decides how much money
 * leaves the business can be unit tested without a database.
 */

/** Statuses where the customer's money was actually taken. */
export const REFUNDABLE_ORDER_STATUSES = [
  "SUCCESS",
  "PARTIALLY_FULFILLED",
  "REFUND_PENDING",
] as const;

export type RefundableOrderStatus = (typeof REFUNDABLE_ORDER_STATUSES)[number];

export function isRefundableOrderStatus(
  status: string,
): status is RefundableOrderStatus {
  return (REFUNDABLE_ORDER_STATUSES as readonly string[]).includes(status);
}

export interface RefundTarget {
  status: string;
  capturedAmount: MoneyInput;
  refundedAmount: MoneyInput;
}

export interface RefundComputation {
  /** Amount credited in this refund, 2dp. */
  amount: string;
  capturedAmount: string;
  refundedAmountBefore: string;
  refundedAmountAfter: string;
  /** How much is still refundable after this refund, 2dp. */
  remainingAfter: string;
  fullyRefunded: boolean;
}

/**
 * Decides how much of an order can go back to the customer.
 *
 * `requested` is optional: leaving it empty means "refund whatever is left", so
 * a retried request can never take more than the customer paid. An amount above
 * the remaining balance is rejected instead of being clamped silently, because
 * the admin would otherwise believe a larger refund went through.
 */
export function computeRefund(
  target: RefundTarget,
  requested?: MoneyInput | null,
): RefundComputation {
  const captured = roundMoney(target.capturedAmount);
  // decimal.js treats 0 as positive, so "must be greater than 0" is spelled
  // with an explicit comparison instead of `isPositive()`.
  if (captured.lte(0)) {
    throw new ConflictError("Đơn hàng chưa chốt tiền nên không có gì để hoàn");
  }

  const refundedBefore = roundMoney(target.refundedAmount);
  const remaining = captured.minus(refundedBefore);
  if (remaining.lte(0)) {
    // Checked before the status so a doubly-clicked REFUNDED order answers
    // "already refunded" instead of "wrong status".
    throw new ConflictError("Đơn hàng đã được hoàn tiền đầy đủ");
  }

  if (!isRefundableOrderStatus(target.status)) {
    throw new ConflictError(
      "Chỉ hoàn tiền được đơn đã chốt tiền (SUCCESS, PARTIALLY_FULFILLED hoặc REFUND_PENDING)",
    );
  }

  const amount =
    requested === undefined || requested === null
      ? remaining
      : roundMoney(requested);

  if (amount.lte(0) || !amount.isFinite()) {
    throw new ValidationError("Số tiền hoàn phải lớn hơn 0");
  }
  if (amount.greaterThan(remaining)) {
    throw new ConflictError(
      `Số tiền hoàn vượt quá số còn lại (${money(remaining)}đ)`,
    );
  }

  const refundedAfter = refundedBefore.plus(amount);

  return {
    amount: money(amount),
    capturedAmount: money(captured),
    refundedAmountBefore: money(refundedBefore),
    refundedAmountAfter: money(refundedAfter),
    remainingAfter: money(captured.minus(refundedAfter)),
    fullyRefunded: refundedAfter.gte(captured),
  };
}
