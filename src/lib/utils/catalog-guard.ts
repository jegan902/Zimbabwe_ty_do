/**
 * Catalogue deactivation guard.
 *
 * When a supplier API returns a truncated page (timeout, pagination bug, partial
 * outage) every SKU that is missing from the response looks "deleted". The sync
 * then deactivates them all, and the storefront silently empties itself. This
 * guard refuses to apply a mass deactivation and asks a human to look instead.
 */

export const DEFAULT_MAX_DEACTIVATION_RATIO = 0.3;
export const DEFAULT_MIN_CATALOG_SIZE = 10;

export interface DeactivationGuardInput {
  /** SKUs the supplier returned in this cycle. */
  total: number;
  /** Previously known SKUs that were missing from this cycle. */
  vanished: number;
  /** Share of the catalogue allowed to vanish, 0..1. */
  maxRatio?: number;
  /** Catalogues below this size fluctuate for legitimate reasons. */
  minCatalogSize?: number;
}

export interface DeactivationGuardResult {
  skip: boolean;
  ratio: number;
  reason: string | null;
}

function toCount(value: number): number {
  return Number.isFinite(value) && value > 0 ? Math.trunc(value) : 0;
}

export function normalizeRatio(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value) || value <= 0) {
    return DEFAULT_MAX_DEACTIVATION_RATIO;
  }
  return Math.min(1, value);
}

export function normalizeMinCatalogSize(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value) || value < 1) {
    return DEFAULT_MIN_CATALOG_SIZE;
  }
  return Math.trunc(value);
}

export function evaluateDeactivationGuard(
  input: DeactivationGuardInput,
): DeactivationGuardResult {
  const total = toCount(input.total);
  const vanished = toCount(input.vanished);
  // The reference is the catalogue we knew BEFORE this cycle. Using the response
  // size would hide the worst case: a supplier that answers with 5 SKUs out of
  // 1000 would look like a 0% loss.
  const previousSize = total + vanished;
  const ratio = previousSize > 0 ? vanished / previousSize : 0;
  const maxRatio = normalizeRatio(input.maxRatio);
  const minCatalogSize = normalizeMinCatalogSize(input.minCatalogSize);

  if (vanished === 0) {
    return { skip: false, ratio: 0, reason: null };
  }

  // Small catalogues legitimately change a lot between cycles.
  if (previousSize < minCatalogSize) {
    return { skip: false, ratio, reason: null };
  }

  if (ratio > maxRatio) {
    return {
      skip: true,
      ratio,
      reason: `${vanished}/${previousSize} SKU (${Math.round(ratio * 100)}%) đã biến mất khỏi phản hồi nhà cung cấp, vượt ngưỡng ${Math.round(maxRatio * 100)}% — nghi ngờ API trả thiếu dữ liệu`,
    };
  }

  return { skip: false, ratio, reason: null };
}

/** Env input, clamped so a typo cannot disable the guard entirely. */
export function deactivationRatioFromEnv(): number {
  return normalizeRatio(Number(process.env.SYNC_MAX_DEACTIVATION_RATIO));
}

export function minCatalogSizeFromEnv(): number {
  return normalizeMinCatalogSize(Number(process.env.SYNC_MIN_CATALOG_SIZE));
}
