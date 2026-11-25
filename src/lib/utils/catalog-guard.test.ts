import { describe, expect, it } from "vitest";
import {
  DEFAULT_MAX_DEACTIVATION_RATIO,
  DEFAULT_MIN_CATALOG_SIZE,
  evaluateDeactivationGuard,
  normalizeMinCatalogSize,
  normalizeRatio,
} from "@/lib/utils/catalog-guard";

describe("evaluateDeactivationGuard", () => {
  it("does nothing when no SKU disappeared", () => {
    const result = evaluateDeactivationGuard({ total: 100, vanished: 0 });
    expect(result.skip).toBe(false);
    expect(result.ratio).toBe(0);
  });

  it("lets a normal share of the catalogue go", () => {
    // 10 gone out of the 110 SKUs we knew before.
    expect(evaluateDeactivationGuard({ total: 100, vanished: 10 }).skip).toBe(
      false,
    );
  });

  it("refuses a mass deactivation that looks like a truncated response", () => {
    const result = evaluateDeactivationGuard({ total: 100, vanished: 80 });
    expect(result.skip).toBe(true);
    expect(result.reason).toContain("80/180");
  });

  it("catches the worst case: almost every SKU missing from the response", () => {
    // The supplier answered with 5 SKUs but we used to sell 1005.
    const result = evaluateDeactivationGuard({ total: 5, vanished: 1000 });
    expect(result.skip).toBe(true);
    expect(result.ratio).toBeGreaterThan(0.99);
  });

  it("treats the threshold as inclusive of allowed churn", () => {
    // 30/100 = exactly 30% is allowed by default; 31/100 is not.
    expect(evaluateDeactivationGuard({ total: 70, vanished: 30 }).skip).toBe(
      false,
    );
    expect(evaluateDeactivationGuard({ total: 69, vanished: 31 }).skip).toBe(
      true,
    );
  });

  it("ignores small catalogues, which legitimately change a lot", () => {
    expect(
      evaluateDeactivationGuard({ total: 4, vanished: 3, minCatalogSize: 10 })
        .skip,
    ).toBe(false);
  });

  it("honours a custom ratio", () => {
    expect(
      evaluateDeactivationGuard({ total: 100, vanished: 60, maxRatio: 0.75 })
        .skip,
    ).toBe(false);
  });

  it("refuses everything when the supplier returned nothing but we knew SKUs", () => {
    const result = evaluateDeactivationGuard({ total: 0, vanished: 40 });
    expect(result.skip).toBe(true);
    expect(result.ratio).toBe(1);
  });
});

describe("env normalisation", () => {
  it("falls back to the defaults on a missing or nonsensical value", () => {
    expect(normalizeRatio(undefined)).toBe(DEFAULT_MAX_DEACTIVATION_RATIO);
    expect(normalizeRatio(Number.NaN)).toBe(DEFAULT_MAX_DEACTIVATION_RATIO);
    expect(normalizeRatio(0)).toBe(DEFAULT_MAX_DEACTIVATION_RATIO);
    expect(normalizeMinCatalogSize(undefined)).toBe(DEFAULT_MIN_CATALOG_SIZE);
    expect(normalizeMinCatalogSize(0)).toBe(DEFAULT_MIN_CATALOG_SIZE);
  });

  it("clamps a ratio above 1 and keeps a lower custom ratio", () => {
    expect(normalizeRatio(5)).toBe(1);
    expect(normalizeRatio(0.15)).toBe(0.15);
  });
});
