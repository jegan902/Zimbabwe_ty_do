import type { Supplier } from "@prisma/client";
import { prisma } from "@/lib/utils/db";
import { ConflictError } from "@/lib/utils/errors";
import { encryptSecret } from "./http";

/**
 * The operator's own stock is modelled as one more supplier.
 *
 * Reusing the supplier shape means checkout, pricing, wallet, credential
 * storage, order history and reconciliation all keep working without a second
 * code path. The adapter never calls the network; it reads `ProductStockItem`.
 */

export const INTERNAL_ADAPTER_KEY = "internal";
export const INTERNAL_SUPPLIER_NAME = "Kho nội bộ";
export const INTERNAL_BASE_URL = "internal://stock";

/** Placeholder only: the adapter never sends it anywhere. */
const PLACEHOLDER_API_KEY = "internal-local-source";

export function isInternalAdapter(
  adapterKey: string | null | undefined,
): boolean {
  return adapterKey === INTERNAL_ADAPTER_KEY;
}

/**
 * Finds or creates the singleton supplier row.
 *
 * Auto-sync is disabled from the start: there is nothing to poll, and an
 * "active supplier that never synced" would otherwise be reported as unhealthy
 * by the sync health scan.
 */
export async function ensureInternalSupplier(): Promise<Supplier> {
  const existing = await prisma.supplier.findFirst({
    where: { adapterKey: INTERNAL_ADAPTER_KEY },
    include: { syncSettings: true },
  });

  if (existing) {
    if (!existing.syncSettings) {
      await prisma.supplierSyncSettings.create({
        data: {
          supplierId: existing.id,
          syncInterval: 300,
          isAutoSyncEnabled: false,
          nextSyncAt: null,
        },
      });
    }
    return existing;
  }

  const sameName = await prisma.supplier.findUnique({
    where: { name: INTERNAL_SUPPLIER_NAME },
    select: { id: true, adapterKey: true },
  });

  if (sameName) {
    throw new ConflictError(
      `Đã có nhà cung cấp tên "${INTERNAL_SUPPLIER_NAME}" nhưng không phải kho nội bộ. Vui lòng đổi tên nhà cung cấp đó trước khi dùng kho tài khoản.`,
    );
  }

  return prisma.supplier.create({
    data: {
      name: INTERNAL_SUPPLIER_NAME,
      adapterKey: INTERNAL_ADAPTER_KEY,
      baseUrl: INTERNAL_BASE_URL,
      apiKey: encryptSecret(PLACEHOLDER_API_KEY),
      status: "ACTIVE",
      isPublic: false,
      priority: 0,
      timeoutMs: 5_000,
      supportsBalanceApi: false,
      supportsStock: true,
      supportsWebhook: false,
      connectionStatus: "LOCAL",
      profitType: "PERCENTAGE",
      profitValue: 0,
      syncSettings: {
        create: {
          syncInterval: 300,
          isAutoSyncEnabled: false,
          nextSyncAt: null,
        },
      },
    },
  });
}
