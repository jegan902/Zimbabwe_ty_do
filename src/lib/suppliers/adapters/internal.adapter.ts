import type {
  AdapterContext,
  NormalizedProduct,
  ProductListResult,
  PurchaseOutcome,
  PurchaseRequest,
  SupplierAdapter,
  SupplierOrderStatus,
  SupplierProfile,
} from "../supplier.interface";
import { prisma } from "@/lib/utils/db";
import { decryptData } from "@/lib/utils/crypto";
import { SupplierUnavailableError } from "@/lib/utils/errors";
import logger from "@/lib/utils/logger";
import { INTERNAL_ADAPTER_KEY } from "../internal";
import { CUSTOMER_OUT_OF_STOCK_MESSAGE } from "../purchase-result";

/**
 * `decipher.final()` reports "Unsupported state or unable to authenticate data"
 * when the auth tag does not match, which in practice means ENCRYPTION_KEY changed
 * without a re-encryption pass. Operators only see that OpenSSL string otherwise.
 */
function describePurchaseError(error: unknown): string {
  const message =
    error instanceof Error
      ? error.message
      : "Không lấy được tài khoản từ kho nội bộ";

  if (
    /authenticate data|bad decrypt|Invalid encrypted payload/i.test(message)
  ) {
    return "Không giải mã được dữ liệu kho (sai ENCRYPTION_KEY). Chạy `npm run db:reencrypt-secrets` với khoá cũ rồi thử lại.";
  }

  return message;
}

/**
 * Internal stock adapter.
 *
 * The catalogue is the operator's own warehouse: every `SupplierProduct` row
 * with this supplier points at a `Product`, and the sellable units are
 * `ProductStockItem` rows. Nothing here performs HTTP.
 *
 * Purchase semantics follow the adapter contract:
 *  - a definitive rejection (not enough accounts) is `FAILED`, never a throw;
 *  - the units are taken with `FOR UPDATE SKIP LOCKED` so two concurrent orders
 *    can never be handed the same account.
 */
export class InternalStockAdapter implements SupplierAdapter {
  readonly key = INTERNAL_ADAPTER_KEY;
  readonly requiresCredentials = false;

  readonly supportsBalance = false;
  readonly supportsStock = true;
  readonly supportsWebhook = false;

  async getProfile(): Promise<SupplierProfile> {
    return { rawStatus: "LOCAL", currency: "VND" };
  }

  async getProducts(context: AdapterContext): Promise<ProductListResult> {
    const skus = await prisma.supplierProduct.findMany({
      where: { supplierId: context.supplierId },
      select: {
        id: true,
        supplierProductId: true,
        name: true,
        description: true,
        image: true,
        supplierCost: true,
        supplierCategoryName: true,
        category: { select: { id: true, name: true } },
      },
    });

    if (skus.length === 0) return { products: [], categories: [] };

    const mappings = await prisma.productSupplierMapping.findMany({
      where: { supplierProductId: { in: skus.map((s) => s.id) } },
      select: { supplierProductId: true, productId: true },
    });
    const productBySku = new Map(
      mappings.map((m) => [m.supplierProductId, m.productId]),
    );

    const productIds = [...new Set(mappings.map((m) => m.productId))];
    const counts = await prisma.productStockItem.groupBy({
      by: ["productId"],
      where: { productId: { in: productIds }, status: "AVAILABLE" },
      _count: { _all: true },
    });
    const availableByProduct = new Map(
      counts.map((c) => [c.productId, c._count._all]),
    );

    const products: NormalizedProduct[] = skus.map((sku) => {
      const productId = productBySku.get(sku.id);
      const stock = productId ? (availableByProduct.get(productId) ?? 0) : 0;

      return {
        supplierProductId: sku.supplierProductId,
        name: sku.name,
        description: sku.description,
        image: sku.image,
        categoryId: sku.category?.id ?? null,
        categoryName: sku.category?.name ?? sku.supplierCategoryName ?? null,
        cost: sku.supplierCost.toString(),
        stock,
        isActive: stock > 0,
        rawStatus: stock > 0 ? "ACTIVE" : "OUT_OF_STOCK",
        raw: { source: "internal", productId },
      };
    });

    const categories = [
      ...new Map(
        products
          .filter((p) => p.categoryId && p.categoryName)
          .map((p) => [
            p.categoryId as string,
            { id: p.categoryId as string, name: p.categoryName as string },
          ]),
      ).values(),
    ];

    return { products, categories };
  }

  async getProduct(
    context: AdapterContext,
    supplierProductId: string,
  ): Promise<NormalizedProduct> {
    const sku = await prisma.supplierProduct.findUnique({
      where: {
        supplierId_supplierProductId: {
          supplierId: context.supplierId,
          supplierProductId,
        },
      },
      select: {
        id: true,
        supplierProductId: true,
        name: true,
        description: true,
        image: true,
        supplierCost: true,
        supplierCategoryName: true,
        category: { select: { id: true, name: true } },
      },
    });

    if (!sku) {
      throw new SupplierUnavailableError(
        "SKU nội bộ không tồn tại trong kho tài khoản",
      );
    }

    const productId = await this.resolveProductId(sku.id);
    const stock = productId
      ? await prisma.productStockItem.count({
          where: { productId, status: "AVAILABLE" },
        })
      : 0;

    return {
      supplierProductId: sku.supplierProductId,
      name: sku.name,
      description: sku.description,
      image: sku.image,
      categoryId: sku.category?.id ?? null,
      categoryName: sku.category?.name ?? sku.supplierCategoryName ?? null,
      cost: sku.supplierCost.toString(),
      stock,
      isActive: stock > 0,
      rawStatus: stock > 0 ? "ACTIVE" : "OUT_OF_STOCK",
      raw: { source: "internal", productId },
    };
  }

  async buyProduct(
    context: AdapterContext,
    request: PurchaseRequest,
  ): Promise<PurchaseOutcome> {
    if (!Number.isInteger(request.quantity) || request.quantity < 1) {
      return {
        status: "FAILED",
        errorCode: "INVALID_QUANTITY",
        message: "Số lượng không hợp lệ",
        definitive: true,
        raw: null,
      };
    }

    try {
      const outcome = await prisma.$transaction(async (tx) => {
        const sku = await tx.supplierProduct.findUnique({
          where: {
            supplierId_supplierProductId: {
              supplierId: context.supplierId,
              supplierProductId: request.supplierProductId,
            },
          },
          select: { id: true },
        });

        if (!sku) {
          return {
            status: "FAILED" as const,
            errorCode: "SKU_NOT_FOUND",
            message: "SKU nội bộ không còn tồn tại",
            definitive: true,
            raw: null,
          };
        }

        const mapping =
          (await tx.productSupplierMapping.findFirst({
            where: { supplierProductId: sku.id, isActive: true },
            select: { productId: true },
          })) ??
          (await tx.productSupplierMapping.findFirst({
            where: { supplierProductId: sku.id },
            select: { productId: true },
          }));

        if (!mapping) {
          return {
            status: "FAILED" as const,
            errorCode: "SKU_NOT_MAPPED",
            message: "SKU nội bộ chưa được gắn với sản phẩm nào",
            definitive: true,
            raw: null,
          };
        }

        // SKIP LOCKED: concurrent checkouts each take a different slice instead
        // of waiting on (and then re-reading) the same rows.
        const rows = await tx.$queryRaw<
          Array<{ id: string; encryptedData: string }>
        >`
          SELECT id, "encryptedData"
          FROM "ProductStockItem"
          WHERE "productId" = ${mapping.productId} AND status = 'AVAILABLE'
          ORDER BY "createdAt" ASC
          LIMIT ${request.quantity}
          FOR UPDATE SKIP LOCKED
        `;

        if (rows.length < request.quantity) {
          return {
            status: "FAILED" as const,
            errorCode: "OUT_OF_STOCK",
            message: "Kho tài khoản không đủ số lượng cho đơn hàng này",
            customerMessage: CUSTOMER_OUT_OF_STOCK_MESSAGE,
            definitive: true,
            raw: { available: rows.length, requested: request.quantity },
          };
        }

        // Decrypt before touching the rows: a broken ciphertext must fail the
        // purchase without marking those accounts as sold.
        const credentials = rows.map((row) => decryptData(row.encryptedData));

        await tx.productStockItem.updateMany({
          where: { id: { in: rows.map((row) => row.id) } },
          data: {
            status: "SOLD",
            orderId: request.orderId ?? null,
            orderCode: request.reference ?? null,
            soldAt: new Date(),
          },
        });

        return {
          status: "SUCCESS" as const,
          supplierOrderId: `INT-${request.reference ?? Date.now()}`,
          credentials,
          raw: {
            delivered: credentials.length,
            mappingProductId: mapping.productId,
          },
        };
      });

      if (outcome.status === "SUCCESS") {
        const productId = (outcome.raw as { mappingProductId?: string })
          ?.mappingProductId;
        if (productId) {
          // Cached counters only; the money/credential flow already committed.
          const { refreshInternalStock } =
            await import("@/lib/services/stock.service");
          await refreshInternalStock(productId).catch((err) =>
            logger.error(
              { err, productId },
              "Could not refresh internal stock counters",
            ),
          );
        }
      }

      return outcome;
    } catch (error) {
      logger.error({ err: error }, "Internal stock purchase failed");
      return {
        status: "FAILED",
        errorCode: "INTERNAL_STOCK_ERROR",
        message: describePurchaseError(error),
        definitive: true,
        raw: null,
      };
    }
  }

  async getOrder(
    _context: AdapterContext,
    supplierOrderId: string,
  ): Promise<SupplierOrderStatus> {
    const orderCode = supplierOrderId.replace(/^INT-/, "");
    const rows = await prisma.productStockItem.findMany({
      where: { orderCode },
      select: { id: true },
    });

    return {
      supplierOrderId,
      status: rows.length > 0 ? "SUCCESS" : "PENDING",
      credentials: [],
      raw: { orderCode, delivered: rows.length },
    };
  }

  private async resolveProductId(
    supplierProductId: string,
  ): Promise<string | null> {
    const mapping = await prisma.productSupplierMapping.findFirst({
      where: { supplierProductId },
      select: { productId: true },
    });
    return mapping?.productId ?? null;
  }
}

export const internalStockAdapter = new InternalStockAdapter();
