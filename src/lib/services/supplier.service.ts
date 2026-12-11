import { prisma } from "@/lib/utils/db";
import logger from "@/lib/utils/logger";
import { resolveSupplier } from "@/lib/suppliers/registry";
import { d, computeSellingPrice } from "@/lib/utils/money";
import { invalidateProductCache } from "@/lib/cache/cache";
import { pushEvent } from "@/lib/realtime/bus";
import {
  ConflictError,
  NotFoundError,
  SupplierUnavailableError,
} from "@/lib/utils/errors";
import {
  deactivationRatioFromEnv,
  evaluateDeactivationGuard,
  minCatalogSizeFromEnv,
} from "@/lib/utils/catalog-guard";
import { sendAdminAlert } from "@/lib/services/notification.service";
import { refreshSupplierBalance } from "@/lib/services/supplier-balance.service";
import { ProductStatus, Prisma } from "@prisma/client";
import { autoProductStatus } from "@/lib/suppliers/product-state";
import {
  combineSupplierBlocks,
  isSupplierLocked,
  SUPPLIER_LOCKED_NOTICE,
  type SupplierBlock,
} from "@/lib/suppliers/supplier-state";
import { scheduleNextSync } from "@/lib/jobs/sync-settings";

// In-memory sync lock map to prevent concurrent sync executions per supplier
const activeSyncLocks = new Set<string>();

export interface SyncResult {
  supplierId: string;
  logId: string;
  totalProducts: number;
  newProducts: number;
  updatedProducts: number;
  priceChangedProducts: number;
  deactivatedProducts: number;
  failedProducts: number;
  durationMs: number;
  status: "SUCCESS" | "PARTIAL" | "FAILED";
  error?: string;
}

function slugify(text: string): string {
  return text
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[đĐ]/g, "d")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 100);
}

/**
 * Re-derives availability after the supplier itself is switched on or off,
 * without waiting for the next catalogue sync.
 *
 * Admin decisions win: a product marked `INACTIVE` (tạm ngưng) keeps that state
 * and a hidden product stays hidden, so the storefront can show fresh prices
 * without overriding an operator. Only `ACTIVE` ↔ `OUT_OF_STOCK` is recalculated.
 */
export async function recomputeSupplierAvailability(
  supplierId: string,
): Promise<{ mappings: number; products: number }> {
  const supplier = await prisma.supplier.findUnique({
    where: { id: supplierId },
    select: { status: true },
  });
  if (!supplier) return { mappings: 0, products: 0 };
  const supplierActive = supplier.status === "ACTIVE";

  const mappings = await prisma.productSupplierMapping.findMany({
    where: { supplierId },
    select: {
      id: true,
      productId: true,
      isActive: true,
      supplierProduct: { select: { normalizedStatus: true, stock: true } },
    },
  });

  let touchedMappings = 0;
  for (const mapping of mappings) {
    const nextActive =
      supplierActive &&
      mapping.supplierProduct.normalizedStatus === "ACTIVE" &&
      (mapping.supplierProduct.stock === null ||
        mapping.supplierProduct.stock > 0);
    if (mapping.isActive !== nextActive) {
      await prisma.productSupplierMapping.update({
        where: { id: mapping.id },
        data: { isActive: nextActive },
      });
      touchedMappings += 1;
    }
  }

  let touchedProducts = 0;
  for (const productId of [...new Set(mappings.map((m) => m.productId))]) {
    const [product, sellableSources] = await Promise.all([
      prisma.product.findUnique({
        where: { id: productId },
        select: { status: true },
      }),
      prisma.productSupplierMapping.count({
        where: {
          productId,
          isActive: true,
          supplierProduct: { supplier: { status: "ACTIVE" } },
        },
      }),
    ]);
    if (!product) continue;
    // "Tạm ngưng" is the admin's call; this sweep must never reopen it.
    if (product.status === "INACTIVE") continue;

    const nextStatus = sellableSources > 0 ? "ACTIVE" : "OUT_OF_STOCK";
    if (product.status !== nextStatus) {
      await prisma.product.update({
        where: { id: productId },
        data: { status: nextStatus },
      });
      touchedProducts += 1;
    }
  }

  await invalidateProductCache();
  return { mappings: touchedMappings, products: touchedProducts };
}

/**
 * Trạng thái đúng khi admin gỡ đóng băng ("Cho cập nhật").
 *
 * Gỡ đóng băng chỉ là bỏ quyết định của admin; còn bán được hay không vẫn do
 * nguồn cung quyết định. Gán thẳng `ACTIVE` sẽ khiến danh sách báo "Đang bán"
 * cho sản phẩm tồn 0 và phải chờ lần đồng bộ sau mới sửa, nên trạng thái được
 * tính lại ngay từ dữ liệu nhà cung cấp hiện có. Sản phẩm không gắn nhà cung
 * cấp (nhập kho thủ công) dựa vào chính cột tồn kho của nó.
 */
export async function resolveReleaseStatuses(
  productIds: string[],
): Promise<Map<string, ProductStatus>> {
  const result = new Map<string, ProductStatus>();
  if (productIds.length === 0) return result;

  const products = await prisma.product.findMany({
    where: { id: { in: productIds } },
    select: {
      id: true,
      stock: true,
      mappings: {
        select: {
          supplierProduct: {
            select: {
              stock: true,
              normalizedStatus: true,
              supplier: { select: { status: true } },
            },
          },
        },
      },
    },
  });

  for (const product of products) {
    const liveStatuses = product.mappings.map((mapping) =>
      autoProductStatus({
        supplierActive: mapping.supplierProduct?.supplier?.status === "ACTIVE",
        itemActive:
          mapping.supplierProduct?.normalizedStatus === "ACTIVE",
        stock: mapping.supplierProduct?.stock ?? null,
      }),
    );

    const status: ProductStatus =
      liveStatuses.length === 0
        ? product.stock === null || product.stock > 0
          ? "ACTIVE"
          : "OUT_OF_STOCK"
        : liveStatuses.includes("ACTIVE")
          ? "ACTIVE"
          : "OUT_OF_STOCK";
    result.set(product.id, status);
  }

  return result;
}

/**
 * Mức chặn bán mà nguồn cung áp lên một sản phẩm: `null` khi còn ít nhất một
 * nhà cung cấp đang ACTIVE, ngược lại là `LOCKED` (mọi nguồn bị khoá) hoặc
 * `STOPPED` (ngừng bán / hỗn hợp).
 *
 * Dùng cho câu "vui lòng mở khoá / mở bán lại nhà cung cấp": hiện lại một sản
 * phẩm như vậy chỉ làm nó quay về trạng thái không bán được. Sản phẩm nhập kho
 * thủ công (không có mapping) không bao giờ bị coi là bị chặn.
 */
export async function productSupplierBlock(
  productId: string,
): Promise<SupplierBlock | null> {
  const mappings = await prisma.productSupplierMapping.findMany({
    where: { productId },
    select: {
      supplierProduct: {
        select: { supplier: { select: { status: true } } },
      },
    },
  });

  return combineSupplierBlocks(
    mappings.map((mapping) => mapping.supplierProduct?.supplier?.status),
  );
}

/**
 * "Đặt lại" on unlock: discards the admin's own "Ẩn" / "Tạm ngưng" decisions
 * on every product this supplier feeds, so the catalogue mirrors the supplier
 * again. The supplier row is already ACTIVE when this runs, which is why the
 * recompute at the end can only pick ACTIVE or OUT_OF_STOCK from live supply.
 */
export async function resetSupplierOverrides(
  supplierId: string,
): Promise<{ released: number; products: number }> {
  const mappings = await prisma.productSupplierMapping.findMany({
    where: { supplierId },
    select: { productId: true },
  });
  const productIds = [...new Set(mappings.map((m) => m.productId))];
  if (productIds.length === 0) return { released: 0, products: 0 };

  // Unfreeze first: the recompute below deliberately skips `INACTIVE`, so an
  // admin-paused row has to be moved off that value before it can be recalculated.
  const { count: unfrozen } = await prisma.product.updateMany({
    where: { id: { in: productIds }, status: "INACTIVE" },
    data: { status: "OUT_OF_STOCK" },
  });
  const { count: unhidden } = await prisma.product.updateMany({
    where: { id: { in: productIds }, isHidden: true },
    data: { isHidden: false },
  });

  const availability = await recomputeSupplierAvailability(supplierId);
  return { released: unfrozen + unhidden, products: availability.products };
}

export async function testSupplierConnection(supplierId: string) {
  const outcome = await refreshSupplierBalance(supplierId, {
    force: true,
    ignoreBreaker: true,
    probeConnection: true,
  });

  if (outcome.status === "FAILED") {
    throw new SupplierUnavailableError(
      `Kết nối nhà cung cấp thất bại: ${outcome.error ?? "lỗi không xác định"}`,
    );
  }

  return {
    connected: true,
    profile: outcome.profile ?? null,
  };
}

export async function syncSupplierProducts(
  supplierId: string,
  trigger: "MANUAL" | "SCHEDULED" | "WEBHOOK" = "MANUAL",
): Promise<SyncResult> {
  if (activeSyncLocks.has(supplierId)) {
    throw new ConflictError(
      "Tiến trình đồng bộ cho nhà cung cấp này đang chạy",
    );
  }

  const supplierState = await prisma.supplier.findUnique({
    where: { id: supplierId },
    select: { status: true },
  });
  if (!supplierState) throw new NotFoundError("Nhà cung cấp");
  // A locked supplier is out of the pipeline: the catalogue keeps the last known
  // data, and the unlock flow decides whether admin overrides survive. Letting a
  // run through here would rewrite products behind that decision.
  if (isSupplierLocked(supplierState.status)) {
    throw new ConflictError(`${SUPPLIER_LOCKED_NOTICE} trước khi đồng bộ`);
  }

  activeSyncLocks.add(supplierId);
  const startedAt = Date.now();

  const syncLog = await prisma.supplierSyncLog.create({
    data: {
      supplierId,
      trigger,
      status: "RUNNING",
    },
  });

  // Per-SKU trail for the admin detail view. Capped: a pathological supplier feed
  // must never turn a single run into tens of thousands of rows.
  const MAX_LOG_ITEMS = 500;
  const logItems: Prisma.SupplierSyncLogItemCreateManyInput[] = [];
  const recordItem = (
    item: Omit<Prisma.SupplierSyncLogItemCreateManyInput, "logId">,
  ) => {
    if (logItems.length < MAX_LOG_ITEMS) {
      logItems.push({ ...item, logId: syncLog.id });
    }
  };
  const vnd = (value: unknown) =>
    Number(value).toLocaleString("vi-VN", { maximumFractionDigits: 0 });

  try {
    const { supplier, adapter, context } = await resolveSupplier(supplierId);

    // Sync live balance to SupplierBalance if supported
    if (adapter.supportsBalance) {
      try {
        const profile = await adapter.getProfile(context);
        if (
          profile &&
          profile.balance !== undefined &&
          profile.balance !== null
        ) {
          await prisma.supplierBalance.upsert({
            where: { supplierId },
            create: {
              supplierId,
              balance: d(profile.balance).toFixed(2),
              balanceType: "ACTUAL",
              lastUpdatedAt: new Date(),
              lastVerifiedAt: new Date(),
            },
            update: {
              balance: d(profile.balance).toFixed(2),
              balanceType: "ACTUAL",
              lastUpdatedAt: new Date(),
              lastVerifiedAt: new Date(),
            },
          });
        }
      } catch (e) {
        logger.warn(
          { err: e, supplierId },
          "Failed to fetch live balance during sync",
        );
      }
    }

    const result = await adapter.getProducts(context);

    let newProducts = 0;
    let updatedProducts = 0;
    let priceChangedProducts = 0;
    let deactivatedProducts = 0;
    let failedProducts = 0;

    const seenSupplierProductIds = new Set<string>();

    // 1. Process Categories if returned
    const categoryIdMap = new Map<string, string>();
    if (result.categories && result.categories.length > 0) {
      for (const cat of result.categories) {
        const catSlug = slugify(cat.name || cat.id);
        const existingCat = await prisma.category.findFirst({
          where: { OR: [{ slug: catSlug }, { name: cat.name }] },
        });

        if (existingCat) {
          categoryIdMap.set(cat.id, existingCat.id);
        } else {
          try {
            const newCat = await prisma.category.create({
              data: {
                name: cat.name,
                slug: `${catSlug}-${Math.floor(Math.random() * 1000)}`,
              },
            });
            categoryIdMap.set(cat.id, newCat.id);
          } catch (e) {
            logger.warn({ err: e }, "Failed to auto-create category");
          }
        }
      }
    }

    // 2. Process Products
    for (const item of result.products) {
      try {
        seenSupplierProductIds.add(item.supplierProductId);
        const costDecimal = d(item.cost);

        const existingSp = await prisma.supplierProduct.findUnique({
          where: {
            supplierId_supplierProductId: {
              supplierId,
              supplierProductId: item.supplierProductId,
            },
          },
        });

        const previousCost = existingSp ? existingSp.supplierCost : null;
        const isPriceChanged =
          previousCost !== null &&
          !d(previousCost.toString()).equals(costDecimal);

        // What this SKU actually changed on the supplier side — drives the
        // "Cập nhật" list in the admin sync detail dialog.
        const changeNotes: string[] = [];
        if (isPriceChanged) {
          changeNotes.push(
            `Giá nhập: ${vnd(previousCost)} → ${vnd(costDecimal)}`,
          );
        }

        const internalCategoryId = item.categoryId
          ? (categoryIdMap.get(item.categoryId) ?? null)
          : null;

        // Explicit stock 0 from supplier = out of stock → hide on storefront.
        // null stock means the supplier does not expose inventory — do not invent OOS.
        const isSupplierActive = supplier.status === "ACTIVE";
        const isOutOfStock = item.stock !== null && item.stock <= 0;
        const normalizedStatus: ProductStatus =
          item.isActive && !isOutOfStock ? "ACTIVE" : "INACTIVE";
        const mappingActive =
          isSupplierActive && item.isActive && !isOutOfStock;

        if (existingSp) {
          if (existingSp.name !== item.name) {
            changeNotes.push(`Tên: ${existingSp.name} → ${item.name}`);
          }
          // Stock moves on almost every run of a live supplier, and it is the
          // number admins actually watch — so it always earns a row.
          if (existingSp.stock !== item.stock) {
            changeNotes.push(
              `Tồn kho: ${existingSp.stock ?? "-"} → ${item.stock ?? "-"}`,
            );
          }
          if (existingSp.normalizedStatus !== normalizedStatus) {
            changeNotes.push(
              `Trạng thái NCC: ${existingSp.normalizedStatus} → ${normalizedStatus}`,
            );
          }
        }

        const sp = await prisma.supplierProduct.upsert({
          where: {
            supplierId_supplierProductId: {
              supplierId,
              supplierProductId: item.supplierProductId,
            },
          },
          create: {
            supplierId,
            supplierProductId: item.supplierProductId,
            supplierCategoryId: item.categoryId ?? null,
            supplierCategoryName: item.categoryName ?? null,
            name: item.name,
            description: item.description ?? null,
            image: item.image || "/images/products/default-product.jpg",
            supplierCost: costDecimal.toFixed(2),
            previousCost: null,
            stock: item.stock,
            status: item.rawStatus ?? "ACTIVE",
            normalizedStatus,
            isStale: false,
            rawData: item.raw ? JSON.stringify(item.raw) : null,
            lastSyncedAt: new Date(),
            categoryId: internalCategoryId,
          },
          update: {
            name: item.name,
            description: item.description ?? undefined,
            image: item.image ?? undefined,
            supplierCategoryId: item.categoryId ?? null,
            supplierCategoryName: item.categoryName ?? null,
            supplierCost: costDecimal.toFixed(2),
            previousCost: isPriceChanged ? previousCost : undefined,
            stock: item.stock,
            status: item.rawStatus ?? "ACTIVE",
            normalizedStatus,
            isStale: false,
            rawData: item.raw ? JSON.stringify(item.raw) : undefined,
            lastSyncedAt: new Date(),
            lastChangedAt: isPriceChanged ? new Date() : undefined,
            categoryId: internalCategoryId ?? undefined,
          },
        });

        if (existingSp) {
          updatedProducts++;
          if (isPriceChanged) priceChangedProducts++;
        } else {
          newProducts++;
        }

        // 3. Map or Create Internal Product
        let mapping = await prisma.productSupplierMapping.findFirst({
          where: { supplierProductId: sp.id },
          include: { product: true },
        });

        let product = mapping?.product;

        if (!product) {
          // Check if product with slug exists or create
          const baseSlug = slugify(item.name);
          let candidateSlug = baseSlug || `product-${sp.supplierProductId}`;
          const existingBySlug = await prisma.product.findUnique({
            where: { slug: candidateSlug },
          });
          if (existingBySlug) {
            candidateSlug = `${candidateSlug}-${sp.supplierProductId.toLowerCase().slice(-6)}`;
          }

          const calculatedSelling = computeSellingPrice(
            costDecimal,
            supplier.profitType === "PERCENTAGE" ? "PERCENTAGE" : "FIXED",
            supplier.profitValue.toString(),
          );

          product = await prisma.product.create({
            data: {
              name: item.name,
              slug: candidateSlug,
              description: item.description ?? null,
              image: item.image || "/images/products/default-product.jpg",
              categoryId: internalCategoryId,
              supplierCost: costDecimal.toFixed(2),
              sellingPrice: calculatedSelling.toFixed(2),
              profitType: supplier.profitType,
              profitValue: supplier.profitValue,
              pricingMode: "AUTO",
              stock: item.stock,
              // Brand new row: there is no admin decision to protect yet.
              status: autoProductStatus({
                supplierActive: isSupplierActive,
                itemActive: item.isActive,
                stock: item.stock,
              }),
              lastSyncedAt: new Date(),
            },
          });

          await prisma.productSupplierMapping.create({
            data: {
              productId: product.id,
              supplierProductId: sp.id,
              supplierId,
              priority: 100,
              isActive: mappingActive,
            },
          });

          await prisma.productPriceHistory.create({
            data: {
              productId: product.id,
              supplierId,
              supplierProductId: sp.id,
              supplierCost: costDecimal.toFixed(2),
              sellingPrice: calculatedSelling.toFixed(2),
              profitAmount: calculatedSelling.minus(costDecimal).toFixed(2),
              profitRate: supplier.profitValue,
              source: "SYNC",
            },
          });
        } else {
          // Keep mapping active only while the SKU is sellable (active + in stock when known).
          if (mapping && mapping.isActive !== mappingActive) {
            await prisma.productSupplierMapping.update({
              where: { id: mapping.id },
              data: { isActive: mappingActive },
            });
          }

          // An admin "Tạm ngưng" freezes the row: the supplier mirror above is
          // still refreshed, but the internal product keeps its price, stock and
          // status so no later run can silently put it back on sale.
          if (product.status !== "INACTIVE") {
            // Mirror content + cost onto the internal product. MANUAL pricing is never overwritten.
            let newSellingPrice = d(product.sellingPrice.toString());
            const shouldReprice =
              product.pricingMode === "AUTO" && isPriceChanged;
            if (shouldReprice) {
              newSellingPrice = computeSellingPrice(
                costDecimal,
                product.profitType === "PERCENTAGE" ? "PERCENTAGE" : "FIXED",
                product.profitValue.toString(),
              );

              await prisma.productPriceHistory.create({
                data: {
                  productId: product.id,
                  supplierId,
                  supplierProductId: sp.id,
                  supplierCost: costDecimal.toFixed(2),
                  previousCost: previousCost ? previousCost.toString() : null,
                  sellingPrice: newSellingPrice.toFixed(2),
                  previousSellingPrice: product.sellingPrice.toString(),
                  profitAmount: newSellingPrice.minus(costDecimal).toFixed(2),
                  profitRate: product.profitValue,
                  source: "SYNC",
                },
              });
            } else if (product.pricingMode === "AUTO" && !isPriceChanged) {
              // Keep selling price consistent with current supplier markup policy.
              newSellingPrice = computeSellingPrice(
                costDecimal,
                product.profitType === "PERCENTAGE" ? "PERCENTAGE" : "FIXED",
                product.profitValue.toString(),
              );
            }

            await prisma.product.update({
              where: { id: product.id },
              data: {
                name: item.name,
                description: item.description ?? undefined,
                image: item.image ?? undefined,
                categoryId: internalCategoryId ?? undefined,
                supplierCost: costDecimal.toFixed(2),
                sellingPrice:
                  product.pricingMode === "AUTO"
                    ? newSellingPrice.toFixed(2)
                    : undefined,
                stock: item.stock,
                status: autoProductStatus({
                  supplierActive: isSupplierActive,
                  itemActive: item.isActive,
                  stock: item.stock,
                }),
                // `isHidden` is the admin's own switch; a sync never flips it.
                lastSyncedAt: new Date(),
              },
            });
          }
        }

        if (!existingSp) {
          recordItem({
            productId: product.id,
            supplierProductId: item.supplierProductId,
            name: item.name,
            kind: "NEW",
            detail: `Giá nhập ${vnd(costDecimal)} · Tồn kho ${item.stock ?? "N/A"}`,
          });
        } else if (changeNotes.length > 0) {
          recordItem({
            productId: product.id,
            supplierProductId: item.supplierProductId,
            name: item.name,
            kind: "UPDATED",
            detail: changeNotes.join(" · "),
          });
        }
      } catch (itemErr) {
        logger.error(
          { err: itemErr, productId: item.supplierProductId },
          "Error syncing product item",
        );
        failedProducts++;
        recordItem({
          supplierProductId: item.supplierProductId,
          name: item.name,
          kind: "FAILED",
          detail:
            itemErr instanceof Error ? itemErr.message : "Lỗi không xác định",
        });
      }
    }

    // 4. Mark missing sources as stale and stop selling through them.
    // Do not invent "out of stock" — only deactivate the vanished source mapping.
    // A truncated supplier response looks exactly like "the whole catalogue was
    // deleted", so a mass disappearance is refused and left for a human instead.
    let catalogAnomaly: string | null = null;

    if (seenSupplierProductIds.size > 0) {
      const vanished = await prisma.supplierProduct.findMany({
        where: {
          supplierId,
          supplierProductId: { notIn: Array.from(seenSupplierProductIds) },
          isStale: false,
        },
        select: { id: true, name: true, supplierProductId: true },
      });

      const guard = evaluateDeactivationGuard({
        total: result.products.length,
        vanished: vanished.length,
        maxRatio: deactivationRatioFromEnv(),
        minCatalogSize: minCatalogSizeFromEnv(),
      });

      if (guard.skip && guard.reason) {
        catalogAnomaly = guard.reason;
        logger.error(
          {
            supplierId,
            total: result.products.length,
            vanished: vanished.length,
            ratio: guard.ratio,
          },
          "Sync refused to deactivate a mass of products",
        );

        // Daily dedupe: a supplier that keeps returning a truncated page must not
        // mail the admin on every cycle.
        try {
          await sendAdminAlert({
            supplierId,
            type: "SUPPLIER_CATALOG_ANOMALY",
            subject: `[CẢNH BÁO] Đồng bộ ${supplier.name} có thể trả thiếu dữ liệu`,
            body: [
              "Kính gửi Admin,",
              "",
              `Lần đồng bộ vừa rồi của nhà cung cấp ${supplier.name} chỉ trả về ${result.products.length} sản phẩm,`,
              `trong khi ${vanished.length} SKU đang có đã biến mất khỏi phản hồi.`,
              "",
              `Chi tiết: ${guard.reason}`,
              "",
              "Hệ thống đã BỎ QUA việc tạm ngừng các SKU này để tránh làm trống gian hàng.",
              "Vui lòng kiểm tra API nhà cung cấp rồi chạy lại đồng bộ thủ công.",
              "",
              "Trân trọng,",
              "Hệ thống",
            ].join("\n"),
            dedupeKey: `catalog-anomaly-${supplierId}-${Math.floor(Date.now() / 86_400_000)}`,
          });
        } catch (alertErr) {
          logger.error(
            { err: alertErr, supplierId },
            "Could not send catalogue anomaly alert",
          );
        }
      } else if (vanished.length > 0) {
        const vanishedIds = vanished.map((v) => v.id);

        const vanishingById = new Map(vanished.map((v) => [v.id, v]));

        await prisma.supplierProduct.updateMany({
          where: { id: { in: vanishedIds } },
          data: { isStale: true, normalizedStatus: "INACTIVE" },
        });

        const mappings = await prisma.productSupplierMapping.findMany({
          where: { supplierProductId: { in: vanishedIds }, isActive: true },
          select: { id: true, productId: true, supplierProductId: true },
        });

        if (mappings.length > 0) {
          await prisma.productSupplierMapping.updateMany({
            where: { id: { in: mappings.map((m) => m.id) } },
            data: { isActive: false },
          });

          const productIds = [...new Set(mappings.map((m) => m.productId))];
          for (const productId of productIds) {
            const stillActive = await prisma.productSupplierMapping.count({
              where: { productId, isActive: true },
            });
            if (stillActive === 0) {
              // No source left: this is an automatic state, never the admin's
              // "Tạm ngưng", so the product reopens by itself if the SKU returns.
              const { count } = await prisma.product.updateMany({
                where: { id: productId, status: { not: "INACTIVE" } },
                data: { status: "OUT_OF_STOCK", lastSyncedAt: new Date() },
              });
              if (count > 0) deactivatedProducts++;

              const vanishedSku = vanishingById.get(
                mappings.find((m) => m.productId === productId)
                  ?.supplierProductId ?? "",
              );
              recordItem({
                productId,
                supplierProductId: vanishedSku?.supplierProductId ?? "",
                name: vanishedSku?.name ?? "SKU không còn nguồn cung",
                kind: "DEACTIVATED",
                detail: "Không còn trong phản hồi của nhà cung cấp",
              });
            }
          }
        }
      }
    }

    // The trail is a troubleshooting aid — never let a logging failure fail the run.
    if (logItems.length > 0) {
      try {
        await prisma.supplierSyncLogItem.createMany({ data: logItems });
      } catch (logErr) {
        logger.warn(
          { err: logErr, supplierId, logId: syncLog.id },
          "Could not persist sync log items",
        );
      }
    }

    const durationMs = Date.now() - startedAt;
    const syncStatus = catalogAnomaly
      ? "PARTIAL"
      : failedProducts > 0 && newProducts + updatedProducts === 0
        ? "FAILED"
        : failedProducts > 0
          ? "PARTIAL"
          : "SUCCESS";

    await prisma.supplierSyncLog.update({
      where: { id: syncLog.id },
      data: {
        status: syncStatus,
        totalProducts: result.products.length,
        newProducts,
        updatedProducts,
        priceChangedProducts,
        deactivatedProducts,
        failedProducts,
        durationMs,
        error: catalogAnomaly ?? undefined,
        finishedAt: new Date(),
      },
    });

    await prisma.supplier.update({
      where: { id: supplierId },
      data: {
        lastSyncAt: new Date(),
        lastSyncError: null,
        connectionStatus: "CONNECTED",
      },
    });

    await scheduleNextSync(supplierId);

    // Rolling 30-day window: the per-SKU trail is for recent troubleshooting, not
    // an audit ledger, so it must not grow forever.
    await prisma.supplierSyncLogItem
      .deleteMany({
        where: { createdAt: { lt: new Date(Date.now() - 30 * 86_400_000) } },
      })
      .catch(() => undefined);

    await invalidateProductCache();
    pushEvent({
      type: "product.synced",
      supplierId,
      payload: {
        syncLogId: syncLog.id,
        totalProducts: result.products.length,
        newProducts,
        updatedProducts,
        priceChangedProducts,
        deactivatedProducts,
      },
    });
    pushEvent({
      type: "sync.status",
      supplierId,
      payload: { syncLogId: syncLog.id, status: syncStatus, durationMs },
    });

    return {
      supplierId,
      logId: syncLog.id,
      totalProducts: result.products.length,
      newProducts,
      updatedProducts,
      priceChangedProducts,
      deactivatedProducts,
      failedProducts,
      durationMs,
      status: syncStatus,
      error: catalogAnomaly ?? undefined,
    };
  } catch (error) {
    const durationMs = Date.now() - startedAt;
    const errorMsg =
      error instanceof Error ? error.message : "Đồng bộ thất bại";

    // Keep whatever trail was collected before the run blew up.
    if (logItems.length > 0) {
      await prisma.supplierSyncLogItem
        .createMany({ data: logItems })
        .catch(() => undefined);
    }

    await prisma.supplierSyncLog.update({
      where: { id: syncLog.id },
      data: {
        status: "FAILED",
        durationMs,
        error: errorMsg,
        finishedAt: new Date(),
      },
    });

    await prisma.supplier.update({
      where: { id: supplierId },
      data: {
        lastSyncError: errorMsg,
      },
    });

    // Back off even on failure so the scheduler does not hammer a broken API.
    await scheduleNextSync(supplierId).catch(() => undefined);

    pushEvent({
      type: "sync.status",
      supplierId,
      payload: { syncLogId: syncLog.id, status: "FAILED", error: errorMsg },
    });

    throw error;
  } finally {
    activeSyncLocks.delete(supplierId);
  }
}
