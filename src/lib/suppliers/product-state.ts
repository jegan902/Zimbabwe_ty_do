import type { ProductStatus } from "@prisma/client";

/**
 * Status a supplier sync is allowed to write on its own.
 *
 * `INACTIVE` is deliberately excluded: that value belongs to the admin
 * ("Tạm ngưng") and freezes the row, so a catalogue run must never produce it.
 * Everything the supplier controls maps to `ACTIVE` or `OUT_OF_STOCK`, which
 * lets a later healthy run reopen the product without an operator touching it.
 *
 * A `null` stock means the supplier does not publish inventory; that is stale
 * information, not "out of stock", so the product stays sellable.
 */
export function autoProductStatus({
  supplierActive,
  itemActive,
  stock,
}: {
  supplierActive: boolean;
  itemActive: boolean;
  stock: number | null;
}): Extract<ProductStatus, "ACTIVE" | "OUT_OF_STOCK"> {
  const sellable =
    supplierActive && itemActive && (stock === null || stock > 0);
  return sellable ? "ACTIVE" : "OUT_OF_STOCK";
}
