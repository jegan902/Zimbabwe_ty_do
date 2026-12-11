import { NextRequest } from "next/server";
import { requireApiAdmin } from "@/lib/auth/guards";
import { refundOrderAsAdmin } from "@/lib/services/order-refund.service";
import {
  normalizeIdempotencyKey,
  scopedRefundIdempotencyKey,
} from "@/lib/utils/idempotency";
import { ValidationError } from "@/lib/utils/errors";
import { successResponse } from "@/lib/utils/response";
import { apiRouteWithParams } from "@/lib/utils/route";

/** A reason is a sentence for the ledger, not a note field. */
const MAX_REASON_LENGTH = 300;

/** "1.000.000" / "1,000,000" — the way Vietnamese screens write money. */
const THOUSANDS_SEPARATED = /^\d{1,3}(?:[.,]\d{3})+$/;

/**
 * The order page posts a plain number; hand-written or scripted callers can post
 * "1.000.000". Only clearly thousand-separated strings are un-grouped, so
 * "1000.50" still means one thousand and a half instead of a hundred thousand.
 * `computeRefund` owns the upper bound and the rounding.
 */
function parseRefundAmount(raw: unknown): string | undefined {
  if (raw === undefined || raw === null) return undefined;

  if (typeof raw === "number") {
    if (!Number.isFinite(raw) || raw <= 0) {
      throw new ValidationError("Số tiền hoàn không hợp lệ");
    }
    return String(raw);
  }

  if (typeof raw !== "string") {
    throw new ValidationError("Số tiền hoàn không hợp lệ");
  }

  const trimmed = raw.trim();
  if (!trimmed) return undefined;

  const normalised = THOUSANDS_SEPARATED.test(trimmed)
    ? trimmed.replace(/[.,]/g, "")
    : trimmed;
  const numeric = Number(normalised);
  if (!Number.isFinite(numeric) || numeric <= 0) {
    throw new ValidationError("Số tiền hoàn không hợp lệ");
  }
  return String(numeric);
}

/**
 * Admin refund for a settled order: credits the customer wallet, keeps the
 * order counters in step and writes the audit trail. Money never leaves without
 * a retry token, so a double click or a replayed request cannot pay twice.
 */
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

    const { amount, reason, idempotencyKey } = (body ?? {}) as {
      amount?: unknown;
      reason?: unknown;
      idempotencyKey?: unknown;
    };

    const token = normalizeIdempotencyKey(idempotencyKey);
    if (!token) {
      throw new ValidationError(
        "Thiếu Idempotency-Key cho thao tác hoàn tiền (cần để chống hoàn trùng)",
      );
    }

    const result = await refundOrderAsAdmin({
      orderId: id,
      amount: parseRefundAmount(amount),
      reason:
        typeof reason === "string" && reason.trim()
          ? reason.trim().slice(0, MAX_REASON_LENGTH)
          : undefined,
      actor: { id: admin.id, email: admin.email },
      idempotencyKey: scopedRefundIdempotencyKey(id, token)!,
    });

    const displayAmount = Number(result.amount).toLocaleString("vi-VN");

    return successResponse(
      {
        orderCode: result.orderCode,
        status: result.status,
        amount: result.amount,
        capturedAmount: result.capturedAmount,
        refundedAmount: result.refundedAmount,
        availableBalance: result.availableBalance,
        alreadyProcessed: result.alreadyProcessed,
      },
      result.alreadyProcessed
        ? `Giao dịch hoàn ${displayAmount}đ cho đơn ${result.orderCode} đã được ghi nhận trước đó, không hoàn lần hai`
        : `Đã hoàn ${displayAmount}đ vào ví khách cho đơn ${result.orderCode}`,
    );
  },
);
