import { d } from "@/lib/utils/money";

/**
 * Deposit amount reconciliation.
 *
 * The gateway reports everything that reaches the bank account, including
 * transfers that do not match the amount the customer asked for. Crediting the
 * received amount is still correct (the money is real), but the mismatch has to
 * be visible instead of silently treated as a successful intent.
 */

export type DepositAmountStatus = "MATCH" | "UNDERPAID" | "OVERPAID";

/** VND has no minor unit; anything above 1đ is a real difference. */
export const DEPOSIT_AMOUNT_TOLERANCE = 1;

/**
 * Accepted deposit range. The wallet UI prints this exact range in its warning,
 * so both sides must read it from here instead of hardcoding the numbers.
 */
export const MIN_DEPOSIT_AMOUNT = 10_000;
export const MAX_DEPOSIT_AMOUNT = 100_000_000;

export function isDepositAmountInRange(amount: number): boolean {
  return (
    Number.isFinite(amount) &&
    amount >= MIN_DEPOSIT_AMOUNT &&
    amount <= MAX_DEPOSIT_AMOUNT
  );
}

export function describeDepositRange(): string {
  return `${MIN_DEPOSIT_AMOUNT.toLocaleString("vi-VN")}đ – ${MAX_DEPOSIT_AMOUNT.toLocaleString("vi-VN")}đ`;
}

export function classifyDepositAmount(
  expected: string | number,
  received: string | number,
): DepositAmountStatus {
  const expectedAmount = d(expected);
  const receivedAmount = d(received);
  const difference = receivedAmount.minus(expectedAmount).abs();

  if (difference.lessThanOrEqualTo(DEPOSIT_AMOUNT_TOLERANCE)) return "MATCH";
  return receivedAmount.lessThan(expectedAmount) ? "UNDERPAID" : "OVERPAID";
}

export function describeDepositMismatch(
  status: Exclude<DepositAmountStatus, "MATCH">,
  expected: string,
  received: string,
): string {
  const expectedText = d(expected).toFixed(2);
  const receivedText = d(received).toFixed(2);
  return status === "UNDERPAID"
    ? `Khách chuyển thiếu: yêu cầu ${expectedText}đ, nhận ${receivedText}đ`
    : `Khách chuyển thừa: yêu cầu ${expectedText}đ, nhận ${receivedText}đ`;
}
