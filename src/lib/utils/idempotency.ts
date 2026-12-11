import { ValidationError } from "@/lib/utils/errors";

/**
 * Retry-token helpers for money-moving endpoints.
 *
 * Kept free of Prisma imports so they can be unit tested without a database.
 */

const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9._:-]{8,128}$/;

/**
 * Normalises a client retry token. A malformed value is rejected rather than
 * silently dropped, because the caller believes the purchase is protected.
 */
export function normalizeIdempotencyKey(raw: unknown): string | undefined {
  if (raw === null || raw === undefined) return undefined;
  if (typeof raw !== "string") {
    throw new ValidationError("Idempotency-Key không hợp lệ");
  }
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (!IDEMPOTENCY_KEY_PATTERN.test(trimmed)) {
    throw new ValidationError(
      "Idempotency-Key phải dài 8-128 ký tự, chỉ gồm chữ, số và . _ : -",
    );
  }
  return trimmed;
}

/**
 * Keys are stored scoped to the buyer. Without the scope two customers reusing
 * the same value would collide, and a guessed key would be answered with
 * somebody else's order.
 */
export function scopedIdempotencyKey(
  userId: string,
  key?: string,
): string | undefined {
  return key ? `order:${userId}:${key}` : undefined;
}

/**
 * Refund tokens are scoped to the order: the same browser token must not answer
 * two different orders, and a retried admin click has to find its own ledger row.
 */
export function scopedRefundIdempotencyKey(
  orderId: string,
  key?: string,
): string | undefined {
  return key ? `refund:${orderId}:${key}` : undefined;
}
