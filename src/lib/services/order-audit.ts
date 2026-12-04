import { OrderStatus, Prisma } from "@prisma/client";
import logger from "@/lib/utils/logger";

/**
 * Order status trail.
 *
 * An order that changed status without a history row is a document nobody can
 * audit later, which is exactly what happened before: the table existed and was
 * read by the admin screen, but nothing ever wrote to it.
 */

/** Anything that can insert a history row: the client or an open transaction. */
type StatusWriter = Pick<Prisma.TransactionClient, "orderStatusHistory">;

export interface OrderStatusChange {
  orderId: string;
  /** Status before the change. Null/undefined when the order is brand new. */
  from?: OrderStatus | null;
  to: OrderStatus;
  reason?: string | null;
  /** Admin/user id responsible, when the change was not automatic. */
  actorId?: string | null;
}

const MAX_REASON_LENGTH = 500;

export function toHistoryReason(reason?: string | null): string | null {
  if (!reason) return null;
  const trimmed = reason.replace(/\s+/g, " ").trim();
  if (!trimmed) return null;
  return trimmed.length > MAX_REASON_LENGTH
    ? `${trimmed.slice(0, MAX_REASON_LENGTH)}…`
    : trimmed;
}

/**
 * Writes the transition inside the caller's transaction: a status change and
 * its trail commit together, so the ledger can never claim a state that the
 * history does not know about.
 */
export async function recordOrderStatus(
  db: StatusWriter,
  change: OrderStatusChange,
): Promise<void> {
  await db.orderStatusHistory.create({
    data: {
      orderId: change.orderId,
      statusFrom: change.from ?? null,
      statusTo: change.to,
      reason: toHistoryReason(change.reason),
      actorId: change.actorId ?? null,
    },
  });
}

/**
 * Best-effort variant for call sites without a transaction. Losing an audit
 * line must never be the reason a customer loses an order.
 */
export async function recordOrderStatusSafely(
  db: StatusWriter,
  change: OrderStatusChange,
): Promise<void> {
  try {
    await recordOrderStatus(db, change);
  } catch (err) {
    logger.error(
      { err, orderId: change.orderId, from: change.from, to: change.to },
      "Could not append order status history",
    );
  }
}
