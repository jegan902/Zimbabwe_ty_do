import { describe, expect, it } from "vitest";
import {
  computeRefund,
  isRefundableOrderStatus,
  type RefundTarget,
} from "@/lib/services/order-refund";
import { ConflictError, ValidationError } from "@/lib/utils/errors";
import { scopedRefundIdempotencyKey } from "@/lib/utils/idempotency";

const settled: RefundTarget = {
  status: "SUCCESS",
  capturedAmount: "100000.00",
  refundedAmount: "0.00",
};

describe("computeRefund", () => {
  it("refunds the whole captured amount when no amount is requested", () => {
    const refund = computeRefund(settled);

    expect(refund.amount).toBe("100000.00");
    expect(refund.refundedAmountAfter).toBe("100000.00");
    expect(refund.remainingAfter).toBe("0.00");
    expect(refund.fullyRefunded).toBe(true);
  });

  it("keeps the order open when only part of the money goes back", () => {
    const refund = computeRefund(settled, "40000");

    expect(refund.amount).toBe("40000.00");
    expect(refund.refundedAmountAfter).toBe("40000.00");
    expect(refund.remainingAfter).toBe("60000.00");
    expect(refund.fullyRefunded).toBe(false);
  });

  it("can finish a partially refunded order", () => {
    const refund = computeRefund(
      { ...settled, refundedAmount: "40000.00" },
      "60000",
    );

    expect(refund.amount).toBe("60000.00");
    expect(refund.remainingAfter).toBe("0.00");
    expect(refund.fullyRefunded).toBe(true);
  });

  it("defaults to the remainder on a partially refunded order", () => {
    const refund = computeRefund({
      ...settled,
      refundedAmount: "25000.00",
    });

    expect(refund.amount).toBe("75000.00");
    expect(refund.fullyRefunded).toBe(true);
  });

  it("rejects an amount above what is left instead of clamping it", () => {
    expect(() => computeRefund(settled, "100001")).toThrow(ConflictError);
  });

  it("rejects a refund on an order that is already fully refunded", () => {
    expect(() =>
      computeRefund({
        ...settled,
        status: "REFUNDED",
        refundedAmount: "100000.00",
      }),
    ).toThrow(ConflictError);
  });

  it("rejects statuses where the customer was never charged", () => {
    for (const status of ["PENDING", "RESERVED", "FAILED", "VOIDED"]) {
      expect(() => computeRefund({ ...settled, status })).toThrow(
        ConflictError,
      );
    }
  });

  it("rejects zero, negative and non-finite amounts", () => {
    expect(() => computeRefund(settled, "0")).toThrow(ValidationError);
    expect(() => computeRefund(settled, "-5000")).toThrow(ValidationError);
    expect(() => computeRefund(settled, NaN)).toThrow(ValidationError);
  });

  it("only accepts settled statuses as refundable", () => {
    expect(isRefundableOrderStatus("SUCCESS")).toBe(true);
    expect(isRefundableOrderStatus("PARTIALLY_FULFILLED")).toBe(true);
    expect(isRefundableOrderStatus("REFUND_PENDING")).toBe(true);
    expect(isRefundableOrderStatus("REFUNDED")).toBe(false);
    expect(isRefundableOrderStatus("PROCESSING")).toBe(false);
  });
});

describe("scopedRefundIdempotencyKey", () => {
  it("scopes the token to the order being refunded", () => {
    expect(scopedRefundIdempotencyKey("order_1", "token-1")).toBe(
      "refund:order_1:token-1",
    );
  });

  it("returns undefined when there is no token", () => {
    expect(scopedRefundIdempotencyKey("order_1")).toBeUndefined();
  });
});
