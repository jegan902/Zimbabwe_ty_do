import { CACHE_KEYS } from "@/lib/cache/cache";

/**
 * Which catalog listings may be served from Redis.
 *
 * Only page 1 without a search term is cached: it is the page almost every
 * visitor lands on, while deeper pages are a single OFFSET scan that changes as
 * soon as a product is added. Search results are excluded on purpose — a key per
 * query string would grow without bound and a 30s-stale "no results" is the most
 * confusing answer a shop can give.
 *
 * Admin views (`includeHidden`, `status: ALL | INACTIVE`) are never cached: the
 * hidden/active flag is exactly what an admin opens the screen to change.
 */
export function productListCacheKey(params: {
  page: number;
  limit: number;
  categoryId?: string;
  search?: string;
  minPrice?: number;
  maxPrice?: number;
  sortBy?: string;
  status?: string;
  includeHidden?: boolean;
}): string | null {
  if (params.page !== 1) return null;
  if (params.search) return null;
  if (params.includeHidden) return null;
  if (params.status && params.status !== "ACTIVE") return null;

  const priceRange = `${params.minPrice ?? ""}-${params.maxPrice ?? ""}`;

  // The prefix must stay `cache:products:list` — `invalidateProductCache`
  // flushes listings by prefix on every product/sync/category write.
  return [
    CACHE_KEYS.productList,
    "p1",
    params.limit,
    params.categoryId ?? "all",
    params.sortBy ?? "default",
    priceRange || "-",
  ].join(":");
}

/** Short on purpose: stock and sold counters move with every sync. */
export const PRODUCT_LIST_TTL_SECONDS = 30;
