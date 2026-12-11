import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/utils/db";
import { resolveSupplier } from "@/lib/suppliers/registry";
import { isInternalAdapter } from "@/lib/suppliers/internal";
import {
  reserveFundsTx,
  captureFundsTx,
  releaseFundsTx,
} from "@/lib/wallet/wallet.service";
import { d, computeSellingPrice } from "@/lib/utils/money";
import { encryptData, decryptData } from "@/lib/utils/crypto";
import {
  ConflictError,
  InsufficientSupplierBalanceError,
  NotFoundError,
  ValidationError,
} from "@/lib/utils/errors";
import {
  normalizeIdempotencyKey,
  scopedIdempotencyKey,
} from "@/lib/utils/idempotency";
import { realtimeBus } from "@/lib/realtime/bus";
import { recordOrderStatus } from "@/lib/services/order-audit";
import logger from "@/lib/utils/logger";
import crypto from "crypto";

/**
 * Budget for the money-path transactions.
 *
 * An interactive transaction holds one pooled connection for its whole lifetime,
 * and under a burst it first waits for a free connection (`maxWait`) and then for
 * the product/wallet row locks (`timeout`). The Prisma defaults (2s / 5s) turn a
 * short queue into a P2028 failure, so a perfectly valid order dies while the
 * system is merely busy. These values are still bounded: a transaction that needs
 * more than 15s is broken, not slow.
 */
const TX_OPTIONS = { maxWait: 10_000, timeout: 15_000 } as const;

export interface CheckoutInput {
  userId: string;
  productId: string;
  quantity?: number;
  confirmedPrice?: string;
  /**
   * Client-generated retry token. The same value replayed (double click, network
   * retry, partner resend) returns the original order instead of buying twice.
   */
  idempotencyKey?: string;
}

export interface CheckoutResult {
  orderCode: string;
  status: string;
  totalAmount: string;
  credentials: CredentialItem[];
}

export interface CredentialItem {
  position: number;
  raw: string;
  username?: string;
  password?: string;
}

/**
 * Takes stock atomically for admin-managed products (`stock !== null`).
 *
 * The conditional UPDATE is the only reliable guard against overselling: two
 * checkouts that both read "1 left" would otherwise both succeed.
 */
async function consumeStock(
  tx: Prisma.TransactionClient,
  productId: string,
  quantity: number,
) {
  const affected = await tx.$executeRaw`
    UPDATE "Product"
    SET stock = stock - ${quantity}, "updatedAt" = NOW()
    WHERE id = ${productId} AND stock IS NOT NULL AND stock >= ${quantity}
  `;
  if (affected === 0) {
    throw new ConflictError("Sản phẩm hiện đang hết hàng");
  }
}

/** Puts the reserved units back when the purchase fails for good. */
async function restoreStock(
  tx: Prisma.TransactionClient,
  productId: string,
  quantity: number,
) {
  await tx.$executeRaw`
    UPDATE "Product"
    SET stock = stock + ${quantity}, "updatedAt" = NOW()
    WHERE id = ${productId} AND stock IS NOT NULL
  `;
}

/**
 * Charges the supplier balance without a read-modify-write race and appends the
 * matching `SupplierBalanceLog` row.
 *
 * The row is created when missing: a supplier without a balance row used to be
 * skipped silently by the UPDATE, so the real money spent was never recorded
 * anywhere and the balance drifted out of sync forever.
 */
async function debitSupplierBalance(
  tx: Prisma.TransactionClient,
  params: {
    supplierId: string;
    cost: Prisma.Decimal;
    orderId: string;
    orderCode: string;
  },
) {
  const amount = params.cost.toFixed(2);

  await tx.$executeRaw`
    INSERT INTO "SupplierBalance" (id, "supplierId", "lastUpdatedAt")
    VALUES (${crypto.randomUUID()}, ${params.supplierId}, NOW())
    ON CONFLICT ("supplierId") DO NOTHING
  `;

  const rows = await tx.$queryRaw<Array<{ balance: Prisma.Decimal }>>`
    UPDATE "SupplierBalance"
    SET balance = balance - ${amount}::numeric,
        "totalSpent" = "totalSpent" + ${amount}::numeric,
        "lastUpdatedAt" = NOW()
    WHERE "supplierId" = ${params.supplierId}
    RETURNING balance
  `;

  const row = rows[0];
  if (!row) {
    throw new Error("Không cập nhật được số dư nhà cung cấp");
  }

  const balanceAfter = d(row.balance.toString());
  const balanceBefore = balanceAfter.plus(params.cost);

  await tx.supplierBalanceLog.create({
    data: {
      supplierId: params.supplierId,
      balanceBefore: balanceBefore.toFixed(2),
      balanceAfter: balanceAfter.toFixed(2),
      amount: params.cost.toFixed(2),
      transactionType: "PURCHASE",
      referenceId: params.orderId,
      note: `Chi vốn đơn hàng ${params.orderCode}`,
    },
  });
}

/** Keeps audit payloads small enough for a TEXT column. */
function summarizePayload(value: unknown, maxLength = 4000): string | null {
  if (value === undefined || value === null) return null;
  try {
    const json = typeof value === "string" ? value : JSON.stringify(value);
    return json.length > maxLength ? `${json.slice(0, maxLength)}…` : json;
  } catch {
    return null;
  }
}

/**
 * Opens the supplier-side ledger row BEFORE the purchase is sent.
 *
 * `SupplierTransaction` had no writer at all, so a failed or unknown purchase
 * left no trace of what was asked of the supplier or what it answered, and the
 * money could not be reconciled against the provider statement.
 */
async function openSupplierTransaction(params: {
  supplierId: string;
  orderId: string;
  amount: Prisma.Decimal;
  request: Record<string, unknown>;
}): Promise<string> {
  const row = await prisma.supplierTransaction.create({
    data: {
      supplierId: params.supplierId,
      orderId: params.orderId,
      amount: params.amount.toFixed(2),
      status: "PENDING",
      requestData: summarizePayload(params.request),
    },
    select: { id: true },
  });
  return row.id;
}

/** Closes the ledger row with the supplier answer. Never fails the checkout. */
async function settleSupplierTransaction(
  transactionId: string,
  params: {
    status: "SUCCESS" | "FAILED" | "UNKNOWN";
    supplierOrderId?: string | null;
    errorMessage?: string | null;
    response: unknown;
  },
): Promise<void> {
  try {
    await prisma.supplierTransaction.update({
      where: { id: transactionId },
      data: {
        status: params.status,
        supplierTransId: params.supplierOrderId || null,
        errorMessage: params.errorMessage ?? null,
        responseData: summarizePayload(params.response),
        completedAt: new Date(),
      },
    });
  } catch (err) {
    // A repeated provider transaction id is the only expected conflict here, and
    // a bookkeeping failure must not undo a purchase that already happened.
    logger.error(
      { err, supplierTransactionId: transactionId },
      "Could not close supplier transaction ledger row",
    );
  }
}

function decryptedCredentials(
  rows: Array<{ position: number; encryptedData: string }>,
): CredentialItem[] {
  const credentials: CredentialItem[] = [];
  for (const row of rows) {
    try {
      const raw = decryptData(row.encryptedData);
      const parts = raw.split("|");
      credentials.push({
        position: row.position,
        raw,
        username: parts[0]?.trim(),
        password: parts[1]?.trim(),
      });
    } catch (err) {
      logger.error(
        { err, position: row.position },
        "Failed to decrypt credential for order",
      );
    }
  }
  return credentials;
}

/** Rebuilds the response of an order that already exists (idempotent replay). */
async function buildCheckoutResult(orderId: string): Promise<CheckoutResult> {
  const order = await prisma.order.findUniqueOrThrow({
    where: { id: orderId },
    include: { credentials: { orderBy: { position: "asc" } } },
  });

  if (order.status === "SUCCESS" || order.status === "PARTIALLY_FULFILLED") {
    return {
      orderCode: order.orderCode,
      status: order.status,
      totalAmount: order.totalAmount.toString(),
      credentials: decryptedCredentials(order.credentials),
    };
  }

  if (order.status === "FAILED") {
    throw new ConflictError(
      `Đơn hàng ${order.orderCode} trước đó không thành công: ${order.errorDetails ?? "lỗi nhà cung cấp"}`,
    );
  }

  throw new ConflictError(
    `Đơn hàng ${order.orderCode} đang ở trạng thái ${order.status}. Vui lòng kiểm tra lịch sử đơn hàng trước khi thử lại.`,
  );
}

export interface OrderDetailResult {
  id: string;
  orderCode: string;
  product: {
    id: string;
    name: string;
    slug: string;
    image: string | null;
  };
  quantity: number;
  sellingPrice: string;
  totalAmount: string;
  status: string;
  deliveredQuantity: number;
  credentials: CredentialItem[];
  createdAt: Date;
  completedAt: Date | null;
}

export async function checkoutDirect(
  input: CheckoutInput,
): Promise<CheckoutResult> {
  const quantity = Math.max(1, Math.min(10, input.quantity || 1));
  const idempotencyKey = scopedIdempotencyKey(
    input.userId,
    normalizeIdempotencyKey(input.idempotencyKey),
  );

  // 0. Replay of an earlier attempt: double click, browser retry, partner resend.
  // Returning the previous order is what stops a second real purchase at the
  // supplier (and a second charge) on every retried request.
  if (idempotencyKey) {
    const previous = await prisma.order.findUnique({
      where: { idempotencyKey },
      select: { id: true },
    });
    if (previous) return buildCheckoutResult(previous.id);
  }

  // 1. Fetch Product and its Active Mappings
  const product = await prisma.product.findUnique({
    where: { id: input.productId },
    include: {
      // A paused category must block the sale even when the product itself is
      // still marked ACTIVE, otherwise a stale link or the partner API bypasses
      // the admin's decision.
      category: { select: { status: true } },
      mappings: {
        where: { isActive: true },
        include: {
          supplierProduct: {
            include: { supplier: true },
          },
        },
        orderBy: [
          { priority: "asc" },
          { supplierProduct: { supplierCost: "asc" } },
        ],
      },
    },
  });

  if (
    !product ||
    product.status !== "ACTIVE" ||
    product.isHidden ||
    (product.category && product.category.status !== "ACTIVE")
  ) {
    throw new NotFoundError("Sản phẩm không tồn tại hoặc đã ngừng kinh doanh");
  }
  if (product.stock !== null && product.stock <= 0) {
    throw new ConflictError("Sản phẩm hiện đang hết hàng");
  }

  const activeMappings = product.mappings.filter(
    (m: any) => m.supplierProduct?.supplier?.status === "ACTIVE",
  );
  const mapping = activeMappings[0];
  if (!mapping) {
    throw new ConflictError("Sản phẩm hiện tạm hết nguồn cung cấp khả dụng");
  }

  // 2. Pre-purchase Revalidation from Supplier Adapter
  const { supplier, adapter, context } = await resolveSupplier(
    mapping.supplierId,
  );
  let currentCost = d(mapping.supplierProduct.supplierCost.toString());

  try {
    const liveProd = await adapter.getProduct(
      context,
      mapping.supplierProduct.supplierProductId,
    );
    if (!liveProd.isActive) {
      throw new ConflictError(
        "Sản phẩm tạm thời không khả dụng tại nhà cung cấp",
      );
    }
    if (liveProd.raw && typeof liveProd.raw === "object") {
      const rawProd = liveProd.raw as Record<string, any>;
      const minQty =
        typeof rawProd.min === "number"
          ? rawProd.min
          : Number(rawProd.min) || null;
      if (minQty && quantity < minQty) {
        throw new ConflictError(
          `Số lượng mua tối thiểu cho sản phẩm này tại nhà cung cấp là ${minQty}`,
        );
      }
      const maxQty =
        typeof rawProd.max === "number"
          ? rawProd.max
          : Number(rawProd.max) || null;
      if (maxQty && quantity > maxQty) {
        throw new ConflictError(
          `Số lượng mua tối đa cho sản phẩm này tại nhà cung cấp là ${maxQty}`,
        );
      }
    }
    currentCost = d(liveProd.cost);
  } catch (err) {
    if (err instanceof ConflictError) throw err;
    logger.warn(
      { err },
      "Could not fetch live product before checkout, using cached cost",
    );
  }

  // 3. Compute Selling Price (live cost when AUTO; MANUAL keeps admin price)
  const unitSellingPrice =
    product.pricingMode === "AUTO"
      ? computeSellingPrice(
          currentCost,
          product.profitType === "PERCENTAGE" ? "PERCENTAGE" : "FIXED",
          product.profitValue.toString(),
        )
      : d(product.sellingPrice.toString());

  // Customer must confirm when the live price differs from what they saw (DB price)
  // or from a previous confirmation prompt.
  const expectedPrice = input.confirmedPrice
    ? d(input.confirmedPrice)
    : d(product.sellingPrice.toString());
  if (!expectedPrice.equals(unitSellingPrice)) {
    throw new ConflictError("Giá sản phẩm vừa thay đổi", {
      newPrice: unitSellingPrice.toFixed(2),
    });
  }

  const totalAmount = unitSellingPrice.times(quantity);
  const totalCost = currentCost.times(quantity);
  const profit = totalAmount.minus(totalCost);

  // 4. Check Supplier Balance if tracked
  const supplierBalance = await prisma.supplierBalance.findUnique({
    where: { supplierId: supplier.id },
  });
  if (supplier.supportsBalanceApi && supplierBalance) {
    const currentBal = d(supplierBalance.balance.toString());
    if (currentBal.lessThan(totalCost)) {
      // The shop's own account at the supplier is out of money, so this product
      // cannot be delivered right now. The customer is told what they can act on
      // (out of stock) instead of a maintenance message they cannot understand;
      // the real cause stays in the log and in the error code
      // (SUPPLIER_INSUFFICIENT_BALANCE) for admins and partner integrations.
      logger.warn(
        {
          supplierId: supplier.id,
          supplierBalance: currentBal.toFixed(2),
          required: totalCost.toFixed(2),
          productId: product.id,
          quantity,
        },
        "Supplier balance is too low for this checkout",
      );
      throw new InsufficientSupplierBalanceError("Sản phẩm này đã hết hàng");
    }
  }

  // 5. Create the order, hold the customer's money and take stock in ONE
  // transaction. Splitting these writes is what produced PENDING orders with no
  // reservation behind them, and admin-managed stock that never decreased.
  const orderCode = `DH${Date.now().toString().slice(-6)}${Math.random().toString(36).substring(2, 5).toUpperCase()}`;

  let order: { id: string; orderCode: string };
  try {
    order = await prisma.$transaction(async (tx) => {
      // Only admin-managed products carry a stock counter; supplier-synced ones
      // are limited by the supplier, so `stock === null` skips the decrement.
      if (product.stock !== null) {
        await consumeStock(tx, product.id, quantity);
      }

      const created = await tx.order.create({
        data: {
          orderCode,
          userId: input.userId,
          productId: product.id,
          supplierId: supplier.id,
          supplierProductId: mapping.supplierProduct.supplierProductId,
          quantity,
          supplierCost: currentCost.toFixed(2),
          sellingPrice: unitSellingPrice.toFixed(2),
          totalCost: totalCost.toFixed(2),
          totalAmount: totalAmount.toFixed(2),
          profit: profit.toFixed(2),
          status: "PENDING",
          idempotencyKey: idempotencyKey ?? null,
        },
      });

      await reserveFundsTx(tx, {
        userId: input.userId,
        orderId: created.id,
        amount: totalAmount,
        idempotencyKey: `order-reserve-${created.id}`,
      });

      const processing = await tx.order.update({
        where: { id: created.id },
        data: { status: "PROCESSING" },
      });

      await recordOrderStatus(tx, {
        orderId: created.id,
        from: "PENDING",
        to: "PROCESSING",
        reason: "Đã giữ tiền và trừ tồn kho, bắt đầu xử lý với nhà cung cấp",
      });

      return processing;
    }, TX_OPTIONS);
  } catch (err) {
    // Two retries with the same key can pass the replay check together; the
    // unique index lets exactly one of them create the order.
    if (
      err instanceof Prisma.PrismaClientKnownRequestError &&
      err.code === "P2002" &&
      idempotencyKey
    ) {
      const winner = await prisma.order.findUnique({
        where: { idempotencyKey },
        select: { id: true },
      });
      if (winner) return buildCheckoutResult(winner.id);
    }
    throw err;
  }

  // 6. Call Supplier Adapter. The supplier-side ledger row is written first, so
  // the purchase can always be matched against the provider statement even when
  // the answer never arrives.
  const supplierTransactionId = await openSupplierTransaction({
    supplierId: supplier.id,
    orderId: order.id,
    amount: totalCost,
    request: {
      supplierProductId: mapping.supplierProduct.supplierProductId,
      quantity,
      reference: order.orderCode,
    },
  });

  let outcome;
  try {
    outcome = await adapter.buyProduct(context, {
      supplierProductId: mapping.supplierProduct.supplierProductId,
      quantity,
      reference: order.orderCode,
      orderId: order.id,
    });
  } catch (err) {
    logger.error({ err }, "Exception when calling supplier buyProduct");
    outcome = {
      status: "UNKNOWN" as const,
      errorCode: "HTTP_EXCEPTION",
      message:
        err instanceof Error ? err.message : "Mất kết nối với nhà cung cấp",
      raw: null,
    };
  }

  await settleSupplierTransaction(supplierTransactionId, {
    status: outcome.status,
    supplierOrderId:
      outcome.status === "SUCCESS" ? outcome.supplierOrderId : null,
    errorMessage: outcome.status === "SUCCESS" ? null : outcome.message,
    // The delivered accounts are stored encrypted in OrderCredential; keeping the
    // raw success payload here would duplicate the plaintext password.
    response:
      outcome.status === "SUCCESS"
        ? {
            supplierOrderId: outcome.supplierOrderId,
            delivered: outcome.credentials.length,
          }
        : {
            errorCode: outcome.errorCode,
            message: outcome.message,
            raw: outcome.raw,
          },
  });

  // 7. Handle Result
  if (outcome.status === "SUCCESS") {
    const parsedCredentials: CredentialItem[] = [];

    for (let i = 0; i < outcome.credentials.length; i++) {
      const rawCred = outcome.credentials[i];
      const parts = rawCred.split("|");
      parsedCredentials.push({
        position: i + 1,
        raw: rawCred,
        username: parts[0]?.trim(),
        password: parts[1]?.trim(),
      });
    }

    // Capture, credential storage and the status change commit together, and the
    // charge happens FIRST: the supplier already considers the goods delivered,
    // so the money must be taken in the same breath as handing out the accounts.
    try {
      await prisma.$transaction(async (tx) => {
        await captureFundsTx(tx, {
          userId: input.userId,
          orderId: order.id,
          amount: totalAmount,
          description: `Thanh toán đơn hàng ${order.orderCode}`,
        });

        for (let i = 0; i < outcome.credentials.length; i++) {
          await tx.orderCredential.create({
            data: {
              orderId: order.id,
              position: i + 1,
              encryptedData: encryptData(outcome.credentials[i]),
            },
          });
        }

        await tx.order.update({
          where: { id: order.id },
          data: {
            status: "SUCCESS",
            supplierTransId: outcome.supplierOrderId,
            deliveredQuantity: outcome.credentials.length,
            capturedAmount: totalAmount.toFixed(2),
            completedAt: new Date(),
          },
        });

        await recordOrderStatus(tx, {
          orderId: order.id,
          from: "PROCESSING",
          to: "SUCCESS",
          reason: `Nhà cung cấp giao ${outcome.credentials.length} tài khoản, đã chốt tiền`,
        });

        // Own stock has no supplier balance to spend: debiting it would push the
        // "money at the supplier" column negative and trip the low-balance alert
        // for a source that never holds a prepaid balance.
        if (!isInternalAdapter(supplier.adapterKey)) {
          await debitSupplierBalance(tx, {
            supplierId: supplier.id,
            cost: totalCost,
            orderId: order.id,
            orderCode: order.orderCode,
          });
        }
      }, TX_OPTIONS);
    } catch (err) {
      // The supplier delivered but the settlement could not be committed: never
      // leave the order in PROCESSING, where nothing looks for it.
      logger.error(
        { err, orderId: order.id, orderCode: order.orderCode },
        "Order delivered by supplier but settlement failed",
      );
      const message =
        err instanceof Error
          ? err.message
          : "Không chốt được tiền cho đơn hàng";
      await prisma
        .$transaction(async (tx) => {
          await tx.order.update({
            where: { id: order.id },
            data: {
              status: "RECONCILIATION",
              errorCode: "SETTLEMENT_FAILED",
              errorDetails: message,
              reconciliationNote: `Nhà cung cấp đã giao ${outcome.credentials.length} tài khoản nhưng chưa chốt được tiền: ${message}`,
              supplierTransId: outcome.supplierOrderId,
              deliveredQuantity: outcome.credentials.length,
            },
          });

          await recordOrderStatus(tx, {
            orderId: order.id,
            from: "PROCESSING",
            to: "RECONCILIATION",
            reason: `Nhà cung cấp đã giao nhưng chưa chốt được tiền: ${message}`,
          });
        })
        .catch((updateErr) =>
          logger.error(
            { err: updateErr, orderId: order.id },
            "Cannot flag order for reconciliation",
          ),
        );

      realtimeBus.publish({
        type: "order.updated",
        orderId: order.id,
        userId: input.userId,
        payload: { status: "RECONCILIATION", orderCode },
      });

      throw new ConflictError(
        "Đơn hàng đã được nhà cung cấp xử lý nhưng hệ thống chưa chốt được tiền. Đơn đã được đưa vào danh sách đối soát, vui lòng liên hệ hỗ trợ để được xử lý.",
      );
    }

    realtimeBus.publish({
      type: "order.updated",
      orderId: order.id,
      userId: input.userId,
      payload: { status: "SUCCESS", orderCode },
    });

    return {
      orderCode: order.orderCode,
      status: "SUCCESS",
      totalAmount: totalAmount.toFixed(2),
      credentials: parsedCredentials,
    };
  } else if (outcome.status === "FAILED") {
    // Releasing the hold, restoring stock and recording the failure commit
    // together, so a failed order can never keep the money reserved or the stock
    // permanently reduced.
    await prisma.$transaction(async (tx) => {
      await releaseFundsTx(tx, {
        userId: input.userId,
        orderId: order.id,
        // The ledger line is shown to the buyer, so it repeats the same sentence
        // they were given. The supplier's wording stays in `errorDetails`.
        reason: outcome.customerMessage
          ? `Giải phóng tiền giữ chỗ: ${outcome.customerMessage}`
          : undefined,
      });

      if (product.stock !== null) {
        await restoreStock(tx, product.id, quantity);
      }

      await tx.order.update({
        where: { id: order.id },
        data: {
          status: "FAILED",
          errorCode: outcome.errorCode,
          errorDetails: outcome.message,
        },
      });

      await recordOrderStatus(tx, {
        orderId: order.id,
        from: "PROCESSING",
        to: "FAILED",
        reason: `Nhà cung cấp từ chối: ${outcome.message}`,
      });
    }, TX_OPTIONS);

    realtimeBus.publish({
      type: "order.updated",
      orderId: order.id,
      userId: input.userId,
      payload: { status: "FAILED", orderCode },
    });

    // The stored details keep the supplier's own wording for admins; the buyer
    // only reads the curated sentence when the classifier produced one.
    throw new ConflictError(
      outcome.customerMessage ??
        `Đặt hàng không thành công: ${outcome.message}`,
    );
  } else {
    // UNKNOWN - Must Reconcile, DO NOT release, DO NOT double charge
    await prisma.$transaction(async (tx) => {
      await tx.order.update({
        where: { id: order.id },
        data: {
          status: "RECONCILIATION",
          errorCode: outcome.errorCode,
          reconciliationNote: outcome.message,
        },
      });

      await recordOrderStatus(tx, {
        orderId: order.id,
        from: "PROCESSING",
        to: "RECONCILIATION",
        reason: `Nhà cung cấp trả kết quả không xác định: ${outcome.message}`,
      });
    }, TX_OPTIONS);

    realtimeBus.publish({
      type: "order.updated",
      orderId: order.id,
      userId: input.userId,
      payload: { status: "RECONCILIATION", orderCode },
    });

    throw new ConflictError(
      "Đơn hàng đang chờ đối soát kết quả với nhà cung cấp. Vui lòng kiểm tra lại trong lịch sử đơn hàng sau ít phút.",
    );
  }
}

export async function getOrderDetails(
  userId: string,
  orderCode: string,
  isAdmin = false,
): Promise<OrderDetailResult> {
  const order = await prisma.order.findUnique({
    where: { orderCode },
    include: {
      product: {
        select: { id: true, name: true, slug: true, image: true },
      },
      credentials: {
        orderBy: { position: "asc" },
      },
    },
  });

  if (!order) throw new NotFoundError("Đơn hàng");
  if (!isAdmin && order.userId !== userId) {
    throw new NotFoundError("Đơn hàng");
  }

  const credentials: CredentialItem[] = [];
  if (order.status === "SUCCESS" || order.status === "PARTIALLY_FULFILLED") {
    for (const c of order.credentials) {
      try {
        const decrypted = decryptData(c.encryptedData);
        const parts = decrypted.split("|");
        credentials.push({
          position: c.position,
          raw: decrypted,
          username: parts[0]?.trim(),
          password: parts[1]?.trim(),
        });
      } catch (e) {
        logger.error({ err: e }, "Failed to decrypt credential for order");
      }
    }
  }

  return {
    id: order.id,
    orderCode: order.orderCode,
    product: order.product,
    quantity: order.quantity,
    sellingPrice: order.sellingPrice.toString(),
    totalAmount: order.totalAmount.toString(),
    status: order.status,
    deliveredQuantity: order.deliveredQuantity,
    credentials,
    createdAt: order.createdAt,
    completedAt: order.completedAt,
  };
}

export async function listUserOrders(userId: string, page = 1, limit = 10) {
  const skip = (page - 1) * limit;

  const [items, total] = await Promise.all([
    prisma.order.findMany({
      where: { userId },
      orderBy: { createdAt: "desc" },
      skip,
      take: limit,
      include: {
        product: {
          select: { id: true, name: true, slug: true, image: true },
        },
      },
    }),
    prisma.order.count({ where: { userId } }),
  ]);

  return {
    items: items.map((o) => ({
      id: o.id,
      orderCode: o.orderCode,
      product: o.product,
      quantity: o.quantity,
      totalAmount: o.totalAmount.toString(),
      status: o.status,
      deliveredQuantity: o.deliveredQuantity,
      createdAt: o.createdAt,
    })),
    total,
    page,
    limit,
    totalPages: Math.ceil(total / limit),
  };
}
