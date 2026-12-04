import { describe, expect, it } from "vitest";
import {
  MAX_DEPOSIT_AMOUNT,
  MIN_DEPOSIT_AMOUNT,
  classifyDepositAmount,
  describeDepositMismatch,
  describeDepositRange,
  isDepositAmountInRange,
} from "@/lib/utils/deposit-amount";

describe("isDepositAmountInRange", () => {
  it("accepts the exact boundaries", () => {
    expect(isDepositAmountInRange(MIN_DEPOSIT_AMOUNT)).toBe(true);
    expect(isDepositAmountInRange(MAX_DEPOSIT_AMOUNT)).toBe(true);
  });

  it("rejects amounts one đồng outside the range", () => {
    expect(isDepositAmountInRange(MIN_DEPOSIT_AMOUNT - 1)).toBe(false);
    expect(isDepositAmountInRange(MAX_DEPOSIT_AMOUNT + 1)).toBe(false);
  });

  it("rejects non-finite input", () => {
    expect(isDepositAmountInRange(Number.NaN)).toBe(false);
    expect(isDepositAmountInRange(Number.POSITIVE_INFINITY)).toBe(false);
  });

  it("renders the range the wallet page prints", () => {
    expect(describeDepositRange()).toBe("10.000đ – 100.000.000đ");
  });
});

describe("classifyDepositAmount", () => {
  it("treats an exact transfer as a match", () => {
    expect(classifyDepositAmount("100000.00", 100000)).toBe("MATCH");
  });

  it("ignores sub-đồng noise from the gateway", () => {
    expect(classifyDepositAmount("100000.00", "100000.99")).toBe("MATCH");
    expect(classifyDepositAmount("100000.00", "99999.5")).toBe("MATCH");
  });

  it("flags a short transfer", () => {
    expect(classifyDepositAmount("100000.00", "99000")).toBe("UNDERPAID");
  });

  it("flags an over transfer, including the amount the customer forgot to change", () => {
    expect(classifyDepositAmount("100000.00", "200000")).toBe("OVERPAID");
  });

  it("compares decimal strings without floating point drift", () => {
    expect(classifyDepositAmount("1000000.10", "1000000.10")).toBe("MATCH");
    // 0.02đ short is still inside the 1đ tolerance.
    expect(classifyDepositAmount("1000000.30", "1000000.28")).toBe("MATCH");
    // A whole đồng short is a real difference.
    expect(classifyDepositAmount("1000000.30", "999999.28")).toBe("UNDERPAID");
  });
});

describe("describeDepositMismatch", () => {
  it("spells out both amounts so an admin can act on the email alone", () => {
    const text = describeDepositMismatch("UNDERPAID", "100000", "50000");
    expect(text).toContain("100000.00");
    expect(text).toContain("50000.00");
    expect(text).toContain("thiếu");
  });

  it("labels the overpaid direction", () => {
    expect(describeDepositMismatch("OVERPAID", "100000", "150000")).toContain(
      "thừa",
    );
  });
});
