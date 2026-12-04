import type { Prisma, StockImportStatus } from "@prisma/client";
import { prisma } from "@/lib/utils/db";
import {
  encryptData,
  decryptData,
  hmacStockData,
  maskCredential,
} from "@/lib/utils/crypto";
import {
  ConflictError,
  NotFoundError,
  ValidationError,
} from "@/lib/utils/errors";
import { invalidateProductCache } from "@/lib/cache/cache";
import {
  ensureInternalSupplier,
  isInternalAdapter,
} from "@/lib/suppliers/internal";
import logger from "@/lib/utils/logger";
import {
  MAX_STOCK_LINES,
  MAX_STOCK_LINE_LENGTH,
  parseStockFile,
} from "@/lib/utils/stock-parse";

/**
 * Internal stock (accounts the operator owns).
 *
 * The database is the source of truth; `Product.stock` / `SupplierProduct.stock`
 * are derived counters kept in step on every import, sale and void, and healed
 * by `reconcileStockCounts` so a crash cannot leave the storefront selling
 * accounts that no longer exist.
 */

export const MAX_STOCK_FILE_BYTES = 5 * 1024 * 1024;

// Parsing lives in a Prisma-free module so it can be unit tested directly.
export { MAX_STOCK_LINES, MAX_STOCK_LINE_LENGTH, parseStockFile };
export type { ParsedStockFile, ParsedStockLine } from "@/lib/utils/stock-parse";

const IMPORT_CHUNK_SIZE = 1_000;
const MAX_REPORTED_INVALID = 200;
const MAX_REPORT_PRODUCTS = 5_000;

// ---------------------------------------------------------------------------
// Internal SKU plumbing
// ---------------------------------------------------------------------------

export interface InternalSku {
  supplierId: string;
  supplierProductRowId: string;
  /** Value stored in SupplierProduct.supplierProductId: the product id. */
  sku: string;
}

export async function ensureInternalSku(
  productId: string,
): Promise<InternalSku> {
  const product = await prisma.product.findUnique({
    where: { id: productId },
    select: {
      id: true,
      name: true,
      description: true,
      image: true,
      supplierCost: true,
      categoryId: true,
    },
  });
  if (!product) throw new NotFoundError("Sản phẩm");

  const supplier = await ensureInternalSupplier();
  const sku = product.id;

  const supplierProduct = await prisma.supplierProduct.upsert({
    where: {
      supplierId_supplierProductId: {
        supplierId: supplier.id,
        supplierProductId: sku,
      },
    },
    create: {
      supplierId: supplier.id,
      supplierProductId: sku,
      name: product.name,
      description: product.description,
      image: product.image,
      supplierCost: product.supplierCost,
      categoryId: product.categoryId,
      stock: 0,
      status: "ACTIVE",
      normalizedStatus: "ACTIVE",
      lastSyncedAt: new Date(),
    },
    update: {
      name: product.name,
      description: product.description ?? undefined,
      image: product.image ?? undefined,
      supplierCost: product.supplierCost,
      categoryId: product.categoryId ?? undefined,
      lastSyncedAt: new Date(),
    },
  });

  const existingMapping = await prisma.productSupplierMapping.findFirst({
    where: { productId, supplierProductId: supplierProduct.id },
    select: { id: true },
  });

  if (existingMapping) {
    await prisma.productSupplierMapping.update({
      where: { id: existingMapping.id },
      data: { isActive: true },
    });
  } else {
    await prisma.productSupplierMapping.create({
      data: {
        productId,
        supplierProductId: supplierProduct.id,
        supplierId: supplier.id,
        // Own stock is preferred over an external supplier by default.
        priority: 0,
        isActive: true,
      },
    });
  }

  return {
    supplierId: supplier.id,
    supplierProductRowId: supplierProduct.id,
    sku,
  };
}

async function internalSupplierId(): Promise<string> {
  const supplier = await ensureInternalSupplier();
  return supplier.id;
}

/** True when every active source of the product is the internal warehouse. */
async function hasOnlyInternalSources(productId: string): Promise<boolean> {
  const mappings = await prisma.productSupplierMapping.findMany({
    where: { productId, isActive: true },
    select: {
      supplierProduct: {
        select: { supplier: { select: { adapterKey: true } } },
      },
    },
  });

  return (
    mappings.length > 0 &&
    mappings.every((m) =>
      isInternalAdapter(m.supplierProduct.supplier.adapterKey),
    )
  );
}

async function countInFlightInternalOrders(productId: string): Promise<number> {
  return prisma.order.count({
    where: {
      productId,
      supplierId: await internalSupplierId(),
      status: { in: ["PENDING", "PROCESSING", "RECONCILIATION"] },
    },
  });
}

/**
 * Refreshes the cached counters of the internal SKU (and whether it may be
 * selected as a source). Never touches `Product.stock`: that counter is owned by
 * checkout so an in-flight reservation is not double-counted here.
 */
export async function refreshInternalStock(productId: string): Promise<number> {
  const supplierId = await internalSupplierId();

  const sku = await prisma.supplierProduct.findUnique({
    where: {
      supplierId_supplierProductId: {
        supplierId,
        supplierProductId: productId,
      },
    },
    select: { id: true },
  });
  if (!sku) return 0;

  const available = await prisma.productStockItem.count({
    where: { productId, status: "AVAILABLE" },
  });

  await prisma.$transaction([
    prisma.supplierProduct.update({
      where: { id: sku.id },
      data: {
        stock: available,
        status: available > 0 ? "ACTIVE" : "OUT_OF_STOCK",
        normalizedStatus: available > 0 ? "ACTIVE" : "INACTIVE",
        isStale: false,
        lastSyncedAt: new Date(),
      },
    }),
    prisma.productSupplierMapping.updateMany({
      where: { supplierProductId: sku.id },
      data: { isActive: available > 0 },
    }),
  ]);

  return available;
}

/** Adds freshly imported units to the sellable counter. */
async function addImportedStock(
  productId: string,
  imported: number,
): Promise<void> {
  if (imported <= 0) return;

  const onlyInternal = await hasOnlyInternalSources(productId);

  if (onlyInternal) {
    // A product that only sells own stock always has a finite counter; the
    // admin-created row may start as NULL ("unlimited"), which is meaningless here.
    await prisma.$executeRaw`
      UPDATE "Product"
      SET stock = COALESCE(stock, 0) + ${imported},
          status = 'ACTIVE',
          "updatedAt" = NOW()
      WHERE id = ${productId}
    `;
    return;
  }

  // Mixed sources keep NULL (supplier-managed). Only a numeric counter changes.
  await prisma.$executeRaw`
    UPDATE "Product"
    SET stock = stock + ${imported}, "updatedAt" = NOW()
    WHERE id = ${productId} AND stock IS NOT NULL
  `;
}

// ---------------------------------------------------------------------------
// Import
// ---------------------------------------------------------------------------

export interface ImportStockInput {
  productId: string;
  fileName?: string | null;
  text: string;
  importedBy?: string | null;
}

export interface ImportStockResult {
  batchId: string;
  totalLines: number;
  imported: number;
  duplicates: number;
  invalid: number;
  warnings: number;
  availableAfter: number;
  status: StockImportStatus;
}

export async function importStock(
  input: ImportStockInput,
): Promise<ImportStockResult> {
  const parsed = parseStockFile(input.text);

  if (parsed.total === 0) {
    throw new ValidationError("File không có dòng tài khoản nào");
  }
  if (parsed.lines.length > MAX_STOCK_LINES) {
    throw new ValidationError(
      `File vượt quá ${MAX_STOCK_LINES.toLocaleString("vi-VN")} dòng, vui lòng chia nhỏ file`,
    );
  }
  if (parsed.lines.length === 0) {
    throw new ValidationError("Không có dòng hợp lệ nào trong file");
  }

  await ensureInternalSku(input.productId);

  const batch = await prisma.stockImportBatch.create({
    data: {
      productId: input.productId,
      fileName: input.fileName ?? null,
      importedBy: input.importedBy ?? null,
      totalLines: parsed.total,
      invalid: parsed.invalid.length,
      status: "IMPORTING",
    },
    select: { id: true },
  });

  let imported = 0;
  let duplicates = 0;

  try {
    for (let i = 0; i < parsed.lines.length; i += IMPORT_CHUNK_SIZE) {
      const chunk = parsed.lines.slice(i, i + IMPORT_CHUNK_SIZE);
      const rows = chunk.map((line) => ({
        productId: input.productId,
        batchId: batch.id,
        dataHash: hmacStockData(line.raw),
        encryptedData: encryptData(line.raw),
      }));

      const result = await prisma.productStockItem.createMany({
        data: rows,
        skipDuplicates: true,
      });

      imported += result.count;
      duplicates += chunk.length - result.count;
    }
  } catch (error) {
    logger.error(
      { err: error, batchId: batch.id, productId: input.productId },
      "Stock import failed",
    );
    await prisma.stockImportBatch
      .update({
        where: { id: batch.id },
        data: {
          status: "FAILED",
          imported,
          duplicates,
          finishedAt: new Date(),
        },
      })
      .catch(() => undefined);
    throw error;
  }

  const status: StockImportStatus =
    imported === 0
      ? "FAILED"
      : duplicates + parsed.invalid.length > 0
        ? "PARTIAL"
        : "COMPLETED";

  const note =
    parsed.invalid.length > 0
      ? JSON.stringify({
          invalid: parsed.invalid.slice(0, MAX_REPORTED_INVALID),
          invalidTotal: parsed.invalid.length,
          warnings: parsed.lines
            .filter((line) => line.warning)
            .slice(0, MAX_REPORTED_INVALID)
            .map((line) => ({
              lineNumber: line.lineNumber,
              warning: line.warning,
            })),
        })
      : null;

  await prisma.stockImportBatch.update({
    where: { id: batch.id },
    data: {
      imported,
      duplicates,
      status,
      note,
      finishedAt: new Date(),
    },
  });

  await addImportedStock(input.productId, imported);
  const availableAfter = await refreshInternalStock(input.productId);

  if (availableAfter > 0) {
    // Importing is an explicit "this product is for sale again" signal.
    await prisma.product.updateMany({
      where: { id: input.productId, status: "OUT_OF_STOCK" },
      data: { status: "ACTIVE" },
    });
  }

  await invalidateProductCache(input.productId);

  return {
    batchId: batch.id,
    totalLines: parsed.total,
    imported,
    duplicates,
    invalid: parsed.invalid.length,
    warnings: parsed.lines.filter((line) => line.warning).length,
    availableAfter,
    status,
  };
}

// ---------------------------------------------------------------------------
// Item operations
// ---------------------------------------------------------------------------

function safeMask(encryptedData: string): string {
  try {
    return maskCredential(decryptData(encryptedData));
  } catch {
    return "[không giải mã được]";
  }
}

export async function listStockItems(params: {
  productId: string;
  status?: "AVAILABLE" | "SOLD" | "VOID" | "ALL";
  page?: number;
  limit?: number;
}) {
  const page = Math.max(1, Math.trunc(params.page || 1));
  const limit = Math.min(100, Math.max(1, params.limit || 20));
  const status =
    params.status && params.status !== "ALL" ? params.status : undefined;

  const where: Prisma.ProductStockItemWhereInput = {
    productId: params.productId,
    ...(status ? { status } : {}),
  };

  const [total, items, statusCounts] = await Promise.all([
    prisma.productStockItem.count({ where }),
    prisma.productStockItem.findMany({
      where,
      // Newest import first, matching "vừa nhập nằm trên cùng" in the admin panel.
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      skip: (page - 1) * limit,
      take: limit,
      select: {
        id: true,
        status: true,
        encryptedData: true,
        orderCode: true,
        soldAt: true,
        createdAt: true,
        batch: { select: { id: true, fileName: true } },
      },
    }),
    // Counts for the whole product, not just the visible page, so the filter tabs
    // can show how many rows each status holds.
    prisma.productStockItem.groupBy({
      by: ["status"],
      where: { productId: params.productId },
      _count: { _all: true },
    }),
  ]);

  const counts: Record<"AVAILABLE" | "SOLD" | "VOID", number> = {
    AVAILABLE: 0,
    SOLD: 0,
    VOID: 0,
  };
  for (const row of statusCounts) counts[row.status] = row._count._all;

  return {
    items: items.map((item) => ({
      id: item.id,
      status: item.status,
      masked: safeMask(item.encryptedData),
      orderCode: item.orderCode,
      soldAt: item.soldAt,
      createdAt: item.createdAt,
      batch: item.batch,
    })),
    counts,
    total,
    page,
    limit,
    totalPages: Math.ceil(total / limit),
  };
}

/**
 * Re-derives the cached counters after accounts leave the vault and flips the
 * product to OUT_OF_STOCK when nothing is left to sell.
 */
async function settleAvailability(
  productId: string,
): Promise<{ available: number }> {
  const available = await refreshInternalStock(productId);

  if (available === 0 && (await hasOnlyInternalSources(productId))) {
    const inFlight = await countInFlightInternalOrders(productId);
    if (inFlight === 0) {
      // Never resurrect a product the admin stopped on purpose.
      await prisma.product.updateMany({
        where: { id: productId, status: { not: "INACTIVE" } },
        data: { status: "OUT_OF_STOCK" },
      });
    }
  }

  await invalidateProductCache(productId);
  return { available };
}

export async function voidStockItem(id: string, actorId: string | null) {
  const item = await prisma.productStockItem.findUnique({
    where: { id },
    select: { id: true, productId: true, status: true },
  });

  if (!item) throw new NotFoundError("Tài khoản trong kho");
  if (item.status !== "AVAILABLE") {
    throw new ConflictError(
      "Chỉ có thể huỷ tài khoản đang còn trong kho (chưa bán)",
    );
  }

  await prisma.$transaction(async (tx) => {
    await tx.productStockItem.update({
      where: { id },
      data: { status: "VOID" },
    });

    await tx.$executeRaw`
      UPDATE "Product"
      SET stock = GREATEST(COALESCE(stock, 0) - 1, 0), "updatedAt" = NOW()
      WHERE id = ${item.productId} AND stock IS NOT NULL
    `;

    await tx.auditLog.create({
      data: {
        userId: actorId,
        action: "STOCK_ITEM_VOID",
        entityType: "ProductStockItem",
        entityId: id,
        metadata: JSON.stringify({ productId: item.productId }),
      },
    });
  });

  return settleAvailability(item.productId);
}

export async function revealStockItem(id: string, actorId: string | null) {
  const item = await prisma.productStockItem.findUnique({
    where: { id },
    select: {
      id: true,
      productId: true,
      status: true,
      orderCode: true,
      soldAt: true,
      encryptedData: true,
    },
  });

  if (!item) throw new NotFoundError("Tài khoản trong kho");

  let credential: string;
  try {
    credential = decryptData(item.encryptedData);
  } catch {
    throw new ConflictError(
      "Không giải mã được tài khoản này (sai ENCRYPTION_KEY?)",
    );
  }

  await prisma.auditLog.create({
    data: {
      userId: actorId,
      action: "STOCK_ITEM_REVEAL",
      entityType: "ProductStockItem",
      entityId: id,
      metadata: JSON.stringify({ productId: item.productId }),
    },
  });

  return {
    id: item.id,
    productId: item.productId,
    status: item.status,
    orderCode: item.orderCode,
    soldAt: item.soldAt,
    credential,
  };
}

/**
 * Removes every still-unsold account that came from one upload (undo a bad file).
 *
 * Rows already sold stay behind: they are the only link between an order and the
 * exact account it consumed. The buyer's copy lives in `OrderCredential`, so the
 * order itself is untouched either way.
 */
export async function deleteBatchStockItems(
  batchId: string,
  actorId: string | null,
) {
  const batch = await prisma.stockImportBatch.findUnique({
    where: { id: batchId },
    select: { id: true, productId: true, fileName: true },
  });
  if (!batch) throw new NotFoundError("Lần nhập");

  // A reserved-but-undelivered account is still AVAILABLE, so removing rows now
  // would make an in-flight order fail. Wait until the queue is empty.
  if ((await countInFlightInternalOrders(batch.productId)) > 0) {
    throw new ConflictError(
      "Sản phẩm đang có đơn nội bộ chưa xử lý xong, thử lại sau",
    );
  }

  const deleted = await prisma.$transaction(async (tx) => {
    const grouped = await tx.productStockItem.groupBy({
      by: ["status"],
      where: { batchId },
      _count: { _all: true },
    });
    const countOf = (status: string) =>
      grouped.find((row) => row.status === status)?._count._all ?? 0;

    const availableRemoved = countOf("AVAILABLE");
    const totalRemoved = countOf("AVAILABLE") + countOf("VOID");
    if (totalRemoved === 0) return 0;

    await tx.productStockItem.deleteMany({
      where: { batchId, status: { not: "SOLD" } },
    });

    if (availableRemoved > 0) {
      // Sold rows left this counter at checkout and voided ones when they were
      // voided; only unsold rows still hold a sellable unit.
      await tx.$executeRaw`
        UPDATE "Product"
        SET stock = GREATEST(COALESCE(stock, 0) - ${availableRemoved}, 0),
            "updatedAt" = NOW()
        WHERE id = ${batch.productId} AND stock IS NOT NULL
      `;
    }

    await tx.auditLog.create({
      data: {
        userId: actorId,
        action: "STOCK_BATCH_CLEAR",
        entityType: "StockImportBatch",
        entityId: batchId,
        metadata: JSON.stringify({
          productId: batch.productId,
          fileName: batch.fileName,
          deleted: totalRemoved,
          available: availableRemoved,
        }),
      },
    });

    return totalRemoved;
  });

  if (deleted === 0) {
    throw new ConflictError(
      "Lần nhập này không còn tài khoản nào có thể xoá (đã bán hết)",
    );
  }

  const { available } = await settleAvailability(batch.productId);
  return { deleted, available };
}

/**
 * Housekeeping: drops the sold rows of one product. The delivered credentials are
 * already copied to `OrderCredential`, so order history and buyer access survive.
 */
export async function deleteSoldStockItems(
  productId: string,
  actorId: string | null,
) {
  const product = await prisma.product.findUnique({
    where: { id: productId },
    select: { id: true },
  });
  if (!product) throw new NotFoundError("Sản phẩm");

  const deleted = await prisma.$transaction(async (tx) => {
    const removed = await tx.productStockItem.deleteMany({
      where: { productId, status: "SOLD" },
    });

    if (removed.count > 0) {
      await tx.auditLog.create({
        data: {
          userId: actorId,
          action: "STOCK_SOLD_PURGE",
          entityType: "Product",
          entityId: productId,
          metadata: JSON.stringify({ deleted: removed.count }),
        },
      });
    }

    return removed.count;
  });

  if (deleted === 0) {
    throw new ConflictError("Sản phẩm không có tài khoản nào đã bán");
  }

  return { deleted };
}

// ---------------------------------------------------------------------------
// Reporting
// ---------------------------------------------------------------------------

export interface StockReportParams {
  categoryId?: string;
  search?: string;
  page?: number;
  limit?: number;
}

function reportWhere(params: StockReportParams): Prisma.ProductWhereInput {
  const where: Prisma.ProductWhereInput = {
    // Products that ever had internal stock belong in this module. Upload history
    // outlives the rows, so a product purged down to zero stays visible here.
    OR: [{ stockItems: { some: {} } }, { stockBatches: { some: {} } }],
  };

  if (params.categoryId) where.categoryId = params.categoryId;
  if (params.search) {
    where.name = { contains: params.search, mode: "insensitive" };
  }

  return where;
}

export async function getStockReport(params: StockReportParams = {}) {
  const page = Math.max(1, Math.trunc(params.page || 1));
  const limit = Math.min(100, Math.max(1, params.limit || 20));
  const where = reportWhere(params);

  const [total, products, totalsByStatus, allProducts] = await Promise.all([
    prisma.product.count({ where }),
    prisma.product.findMany({
      where,
      orderBy: [{ categoryId: "asc" }, { name: "asc" }],
      skip: (page - 1) * limit,
      take: limit,
      select: {
        id: true,
        name: true,
        slug: true,
        stock: true,
        status: true,
        sellingPrice: true,
        category: { select: { id: true, name: true, slug: true } },
      },
    }),
    prisma.productStockItem.groupBy({
      by: ["status"],
      where: { product: where },
      _count: { _all: true },
    }),
    prisma.product.findMany({
      where,
      select: {
        id: true,
        categoryId: true,
        category: { select: { name: true } },
      },
      take: MAX_REPORT_PRODUCTS,
    }),
  ]);

  const pageIds = products.map((p) => p.id);

  const [counts, sales, batches] = await Promise.all([
    pageIds.length
      ? prisma.productStockItem.groupBy({
          by: ["productId", "status"],
          where: { productId: { in: pageIds } },
          _count: { _all: true },
        })
      : Promise.resolve(
          [] as Array<{
            productId: string;
            status: string;
            _count: { _all: number };
          }>,
        ),
    pageIds.length
      ? prisma.order.groupBy({
          by: ["productId"],
          where: {
            productId: { in: pageIds },
            status: { in: ["SUCCESS", "PARTIALLY_FULFILLED"] },
          },
          _sum: { deliveredQuantity: true, totalAmount: true },
        })
      : Promise.resolve(
          [] as Array<{
            productId: string;
            _sum: {
              deliveredQuantity: number | null;
              totalAmount: Prisma.Decimal | null;
            };
          }>,
        ),
    pageIds.length
      ? prisma.stockImportBatch.findMany({
          where: { productId: { in: pageIds } },
          orderBy: { createdAt: "desc" },
          distinct: ["productId"],
          select: { productId: true, createdAt: true, fileName: true },
        })
      : Promise.resolve(
          [] as Array<{
            productId: string;
            createdAt: Date;
            fileName: string | null;
          }>,
        ),
  ]);

  const countMap = new Map<
    string,
    { available: number; sold: number; void: number }
  >();
  for (const row of counts) {
    const entry = countMap.get(row.productId) ?? {
      available: 0,
      sold: 0,
      void: 0,
    };
    if (row.status === "AVAILABLE") entry.available = row._count._all;
    if (row.status === "SOLD") entry.sold = row._count._all;
    if (row.status === "VOID") entry.void = row._count._all;
    countMap.set(row.productId, entry);
  }

  const salesMap = new Map(
    sales.map((row) => [
      row.productId,
      {
        soldUnits: row._sum.deliveredQuantity ?? 0,
        revenue: row._sum.totalAmount?.toString() ?? "0",
      },
    ]),
  );

  const batchMap = new Map(batches.map((row) => [row.productId, row]));

  const items = products.map((product) => {
    const countsForProduct = countMap.get(product.id) ?? {
      available: 0,
      sold: 0,
      void: 0,
    };
    const salesForProduct = salesMap.get(product.id);
    const lastBatch = batchMap.get(product.id);

    return {
      id: product.id,
      name: product.name,
      slug: product.slug,
      status: product.status,
      stock: product.stock,
      sellingPrice: product.sellingPrice.toString(),
      category: product.category,
      available: countsForProduct.available,
      sold: countsForProduct.sold,
      void: countsForProduct.void,
      total:
        countsForProduct.available +
        countsForProduct.sold +
        countsForProduct.void,
      soldUnits: salesForProduct?.soldUnits ?? 0,
      revenue: salesForProduct?.revenue ?? "0",
      lastImportAt: lastBatch?.createdAt ?? null,
      lastImportFileName: lastBatch?.fileName ?? null,
    };
  });

  const totals = {
    available: 0,
    sold: 0,
    void: 0,
    products: total,
    outOfStockProducts: 0,
  };
  for (const row of totalsByStatus) {
    if (row.status === "AVAILABLE") totals.available = row._count._all;
    if (row.status === "SOLD") totals.sold = row._count._all;
    if (row.status === "VOID") totals.void = row._count._all;
  }

  const categoryAgg = new Map<
    string,
    { id: string | null; name: string; available: number; sold: number }
  >();
  let outOfStockProducts = 0;

  if (allProducts.length > 0) {
    const allCounts = await prisma.productStockItem.groupBy({
      by: ["productId", "status"],
      where: {
        productId: { in: allProducts.map((p) => p.id) },
        status: { in: ["AVAILABLE", "SOLD"] },
      },
      _count: { _all: true },
    });
    const statusByProduct = new Map<
      string,
      { available: number; sold: number }
    >();
    for (const row of allCounts) {
      const entry = statusByProduct.get(row.productId) ?? {
        available: 0,
        sold: 0,
      };
      if (row.status === "AVAILABLE") entry.available = row._count._all;
      if (row.status === "SOLD") entry.sold = row._count._all;
      statusByProduct.set(row.productId, entry);
    }

    for (const product of allProducts) {
      const key = product.categoryId ?? "__none__";
      const entry = categoryAgg.get(key) ?? {
        id: product.categoryId,
        name: product.category?.name ?? "Chưa phân loại",
        available: 0,
        sold: 0,
      };
      const statuses = statusByProduct.get(product.id);
      entry.available += statuses?.available ?? 0;
      entry.sold += statuses?.sold ?? 0;
      categoryAgg.set(key, entry);

      if ((statuses?.available ?? 0) === 0) outOfStockProducts += 1;
    }
  }

  const byCategory = [...categoryAgg.values()].sort(
    (a, b) => b.available - a.available,
  );
  totals.outOfStockProducts = outOfStockProducts;

  return {
    items,
    totals,
    byCategory,
    pagination: {
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    },
  };
}

export async function listStockBatches(productId: string, limit = 10) {
  const batches = await prisma.stockImportBatch.findMany({
    where: { productId },
    orderBy: { createdAt: "desc" },
    take: limit,
    select: {
      id: true,
      fileName: true,
      totalLines: true,
      imported: true,
      duplicates: true,
      invalid: true,
      status: true,
      importedBy: true,
      createdAt: true,
      finishedAt: true,
    },
  });

  if (batches.length === 0) return [];

  // How many rows of each upload can still be deleted (sold rows are kept).
  const remaining = await prisma.productStockItem.groupBy({
    by: ["batchId"],
    where: {
      batchId: { in: batches.map((batch) => batch.id) },
      status: { not: "SOLD" },
    },
    _count: { _all: true },
  });
  const remainingByBatch = new Map(
    remaining.map((row) => [row.batchId, row._count._all]),
  );

  return batches.map((batch) => ({
    ...batch,
    remaining: remainingByBatch.get(batch.id) ?? 0,
  }));
}

// ---------------------------------------------------------------------------
// Drift healing
// ---------------------------------------------------------------------------

/**
 * Re-derives the counters from the items themselves.
 *
 * `Product.stock` is only rewritten when no internal order is in flight, because
 * those reservations have already been subtracted from that column and would
 * otherwise be added back by the recount.
 */
export async function reconcileStockCounts(limit = 200): Promise<{
  checked: number;
  adjusted: number;
}> {
  const products = await prisma.product.findMany({
    where: { stockItems: { some: {} } },
    orderBy: { updatedAt: "asc" },
    take: limit,
    select: { id: true, stock: true, status: true },
  });

  let adjusted = 0;

  for (const product of products) {
    const available = await refreshInternalStock(product.id);
    if (!(await hasOnlyInternalSources(product.id))) continue;
    if ((await countInFlightInternalOrders(product.id)) > 0) continue;

    // A manual stop (INACTIVE) is an operator decision this sweep must respect.
    const nextStatus =
      product.status === "INACTIVE"
        ? "INACTIVE"
        : available > 0
          ? product.status === "OUT_OF_STOCK"
            ? "ACTIVE"
            : product.status
          : "OUT_OF_STOCK";

    if (product.stock !== available || product.status !== nextStatus) {
      await prisma.product.update({
        where: { id: product.id },
        data: { stock: available, status: nextStatus },
      });
      adjusted += 1;
    }
  }

  if (adjusted > 0) {
    await invalidateProductCache();
    logger.info(
      { checked: products.length, adjusted },
      "Stock counters reconciled",
    );
  }

  return { checked: products.length, adjusted };
}
