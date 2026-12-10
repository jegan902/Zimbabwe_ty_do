import { describe, expect, it } from "vitest";
import { CACHE_KEYS } from "@/lib/cache/cache";
import {
  productListCacheKey,
  PRODUCT_LIST_TTL_SECONDS,
} from "@/lib/cache/list-key";

const base = { page: 1, limit: 12 };

describe("productListCacheKey", () => {
  it("caches the plain first page", () => {
    const key = productListCacheKey(base);

    expect(key).toBe(`${CACHE_KEYS.productList}:p1:12:all:default:-`);
  });

  it("keeps the invalidateProductCache prefix", () => {
    // `invalidateProductCache` flushes with SCAN MATCH `${CACHE_KEYS.productList}*`.
    expect(productListCacheKey({ ...base, categoryId: "cat1" })).toMatch(
      new RegExp(`^${CACHE_KEYS.productList}`),
    );
  });

  it("separates filters into distinct keys", () => {
    const a = productListCacheKey({
      ...base,
      categoryId: "cat1",
      sortBy: "price_asc",
    });
    const b = productListCacheKey({
      ...base,
      categoryId: "cat2",
      sortBy: "price_asc",
    });
    const c = productListCacheKey({
      ...base,
      categoryId: "cat1",
      sortBy: "newest",
    });
    const d = productListCacheKey({
      ...base,
      categoryId: "cat1",
      sortBy: "price_asc",
      minPrice: 100_000,
    });
    const e = productListCacheKey({
      ...base,
      categoryId: "cat1",
      sortBy: "price_asc",
      maxPrice: 300_000,
    });

    expect(new Set([a, b, c, d, e]).size).toBe(5);
    expect(
      productListCacheKey({ ...base, categoryId: "cat1", sortBy: "price_asc" }),
    ).toBe(a);
  });

  it("includes the page size", () => {
    expect(productListCacheKey({ ...base, limit: 24 })).not.toBe(
      productListCacheKey(base),
    );
  });

  it("never caches deeper pages", () => {
    expect(productListCacheKey({ ...base, page: 2 })).toBeNull();
    expect(productListCacheKey({ ...base, page: 500 })).toBeNull();
  });

  it("never caches search results", () => {
    expect(productListCacheKey({ ...base, search: "iphone" })).toBeNull();
  });

  it("never caches admin views", () => {
    expect(productListCacheKey({ ...base, includeHidden: true })).toBeNull();
    expect(productListCacheKey({ ...base, status: "ALL" })).toBeNull();
    expect(productListCacheKey({ ...base, status: "INACTIVE" })).toBeNull();
    expect(productListCacheKey({ ...base, status: "ACTIVE" })).not.toBeNull();
  });

  it("stays short-lived", () => {
    expect(PRODUCT_LIST_TTL_SECONDS).toBeLessThanOrEqual(60);
  });
});
