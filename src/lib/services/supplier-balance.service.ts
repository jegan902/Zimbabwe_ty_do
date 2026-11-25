import { prisma } from "@/lib/utils/db";
import logger from "@/lib/utils/logger";
import { d } from "@/lib/utils/money";
import { envNumber } from "@/lib/env";
import { pushEvent } from "@/lib/realtime/bus";
import { resolveSupplier } from "@/lib/suppliers/registry";
import type { SupplierProfile } from "@/lib/suppliers/supplier.interface";
import { mapWithConcurrency } from "@/lib/utils/concurrency";

/**
 * Live balance refresh: supplier API -> SupplierBalance.
 *
 * The admin action and the catalog sync both need "what does the supplier say our
 * balance is right now?", and both used to carry their own copy of the upsert.
 * This is the single implementation.
 *
 * Two guards keep a fleet of suppliers from turning one click into a stampede:
 *  - freshness: an adapter that was verified seconds ago is not called again
 *    (unless the caller explicitly forces a refresh);
 *  - breaker: a supplier already in ERROR is left alone for a cooldown window, so
 *    a dead endpoint cannot eat the whole time budget on every click.
 *
 * A failed call NEVER writes a balance: reporting 0 for an unreachable supplier
 * would fire a false "you are out of money" alert.
 */

export const DEFAULT_BALANCE_REFRESH_CONCURRENCY = 4;
export const MAX_BALANCE_REFRESH_CONCURRENCY = 10;
export const DEFAULT_BALANCE_REFRESH_TIMEOUT_MS = 8_000;
export const DEFAULT_BALANCE_REFRESH_FRESHNESS_MINUTES = 5;
export const DEFAULT_BALANCE_REFRESH_BREAKER_MINUTES = 15;

/** Freshness window: a balance verified more recently than this is not re-fetched. */
export function balanceRefreshFreshnessMinutes(): number {
  return Math.max(
    0,
    envNumber(
      "BALANCE_REFRESH_FRESHNESS_MINUTES",
      DEFAULT_BALANCE_REFRESH_FRESHNESS_MINUTES,
    ),
  );
}

/** How long a supplier in ERROR is skipped before it is probed again. */
export function balanceRefreshBreakerMinutes(): number {
  return Math.max(
    1,
    envNumber(
      "BALANCE_REFRESH_BREAKER_MINUTES",
      DEFAULT_BALANCE_REFRESH_BREAKER_MINUTES,
    ),
  );
}

/** Supplier HTTP calls in flight at once. */
export function balanceRefreshConcurrency(): number {
  const configured = Math.round(
    envNumber(
      "BALANCE_REFRESH_CONCURRENCY",
      DEFAULT_BALANCE_REFRESH_CONCURRENCY,
    ),
  );
  return Math.min(MAX_BALANCE_REFRESH_CONCURRENCY, Math.max(1, configured));
}

/**
 * Per-call timeout for the fan-out. Deliberately shorter than Supplier.timeoutMs
 * (30s default) because the fan-out multiplies it by the number of suppliers.
 */
export function balanceRefreshTimeoutMs(): number {
  return Math.max(
    1_500,
    envNumber("BALANCE_REFRESH_TIMEOUT_MS", DEFAULT_BALANCE_REFRESH_TIMEOUT_MS),
  );
}

export type BalanceRefreshStatus =
  | "REFRESHED"
  | "SKIPPED_STALE"
  | "SKIPPED_UNSUPPORTED"
  | "SKIPPED_BREAKER"
  | "FAILED";

export interface BalanceRefreshOutcome {
  supplierId: string;
  supplierName: string;
  status: BalanceRefreshStatus;
  balance?: string;
  error?: string;
  durationMs: number;
  /** Raw profile of the call that just happened. Never persisted. */
  profile?: SupplierProfile;
}

/** Persistable projection: no profile, no credentials. */
export interface BalanceRefreshRecord {
  supplierId: string;
  supplierName: string;
  status: BalanceRefreshStatus;
  balance?: string;
  error?: string;
  durationMs: number;
}

export interface BalanceRefreshSummary {
  total: number;
  refreshed: number;
  skipped: number;
  failed: number;
  outcomes: BalanceRefreshOutcome[];
}

export interface RefreshBalanceOptions {
  /** Bypass the freshness gate. The breaker still applies. */
  force?: boolean;
  /** Bypass the error cooldown. Only for an explicit per-supplier "test now". */
  ignoreBreaker?: boolean;
  timeoutMs?: number;
  /** Write connectionStatus / lastCheckedAt as well (default true). */
  updateConnectionStatus?: boolean;
  /**
   * Call the API even when the adapter does not declare balance support. Used by
   * the per-supplier "test connection" button, which only wants the profile.
   */
  probeConnection?: boolean;
}

export async function refreshSupplierBalance(
  supplierId: string,
  options: RefreshBalanceOptions = {},
): Promise<BalanceRefreshOutcome> {
  const startedAt = Date.now();

  let resolved;
  try {
    resolved = await resolveSupplier(supplierId);
  } catch (error) {
    return {
      supplierId,
      supplierName: supplierId,
      status: "FAILED",
      error:
        error instanceof Error ? error.message : "Không tải được nhà cung cấp",
      durationMs: Date.now() - startedAt,
    };
  }

  const { supplier, adapter, context } = resolved;
  const base = { supplierId: supplier.id, supplierName: supplier.name };

  if (!adapter.supportsBalance && !options.probeConnection) {
    return {
      ...base,
      status: "SKIPPED_UNSUPPORTED",
      durationMs: Date.now() - startedAt,
    };
  }

  const balance = await prisma.supplierBalance.findUnique({
    where: { supplierId: supplier.id },
    select: { lastVerifiedAt: true },
  });

  const now = Date.now();
  if (!options.force) {
    const freshMs = balanceRefreshFreshnessMinutes() * 60_000;
    if (
      balance?.lastVerifiedAt &&
      now - balance.lastVerifiedAt.getTime() < freshMs
    ) {
      return {
        ...base,
        status: "SKIPPED_STALE",
        durationMs: Date.now() - startedAt,
      };
    }
  }

  const breakerMs = balanceRefreshBreakerMinutes() * 60_000;
  if (
    !options.ignoreBreaker &&
    supplier.connectionStatus === "ERROR" &&
    supplier.lastCheckedAt &&
    now - supplier.lastCheckedAt.getTime() < breakerMs
  ) {
    return {
      ...base,
      status: "SKIPPED_BREAKER",
      durationMs: Date.now() - startedAt,
    };
  }

  const timeoutMs = Math.max(
    1_000,
    Math.min(
      options.timeoutMs ?? balanceRefreshTimeoutMs(),
      supplier.timeoutMs || Infinity,
    ),
  );

  try {
    const profile = await adapter.getProfile({ ...context, timeoutMs });

    if (profile?.balance === undefined || profile?.balance === null) {
      if (!options.probeConnection) {
        throw new Error("Adapter không trả về số dư");
      }
      return {
        ...base,
        status: "REFRESHED",
        durationMs: Date.now() - startedAt,
        profile,
      };
    }

    const amount = d(profile.balance).toFixed(2);
    const verifiedAt = new Date();

    await prisma.supplierBalance.upsert({
      where: { supplierId: supplier.id },
      create: {
        supplierId: supplier.id,
        balance: amount,
        // A brand new row must not stay at threshold 0: that silently disables
        // every low-balance alert for the supplier.
        alertThreshold: d(50_000).toFixed(2),
        balanceType: "ACTUAL",
        lastUpdatedAt: verifiedAt,
        lastVerifiedAt: verifiedAt,
      },
      update: {
        balance: amount,
        balanceType: "ACTUAL",
        lastUpdatedAt: verifiedAt,
        lastVerifiedAt: verifiedAt,
      },
    });

    if (options.updateConnectionStatus !== false) {
      await prisma.supplier.update({
        where: { id: supplier.id },
        data: {
          connectionStatus: "CONNECTED",
          connectionError: null,
          lastCheckedAt: verifiedAt,
        },
      });
    }

    pushEvent({
      type: "supplier.balance",
      supplierId: supplier.id,
      payload: {
        balance: amount,
        verifiedAt: verifiedAt.toISOString(),
        source: "api",
      },
    });

    return {
      ...base,
      status: "REFRESHED",
      balance: amount,
      durationMs: Date.now() - startedAt,
      profile,
    };
  } catch (error) {
    const message =
      error instanceof Error
        ? error.message
        : "Lỗi không xác định khi đọc số dư";

    logger.warn(
      { err: error, supplierId: supplier.id },
      "Supplier balance refresh failed",
    );

    if (options.updateConnectionStatus !== false) {
      await prisma.supplier
        .update({
          where: { id: supplier.id },
          data: {
            connectionStatus: "ERROR",
            connectionError: message.slice(0, 500),
            lastCheckedAt: new Date(),
          },
        })
        .catch(() => undefined);
    }

    return {
      ...base,
      status: "FAILED",
      error: message,
      durationMs: Date.now() - startedAt,
    };
  }
}

export interface RefreshBalancesOptions {
  force?: boolean;
  supplierIds?: string[];
  concurrency?: number;
  timeoutMs?: number;
}

/**
 * Refreshes every supplier (ACTIVE or not: money parked at a paused supplier is
 * still the operator's money). Failures are isolated per supplier.
 */
export async function refreshSupplierBalances(
  options: RefreshBalancesOptions = {},
): Promise<BalanceRefreshSummary> {
  const suppliers = await prisma.supplier.findMany({
    where: options.supplierIds?.length
      ? { id: { in: options.supplierIds } }
      : {},
    select: { id: true },
    orderBy: [{ priority: "asc" }, { name: "asc" }],
  });

  const timeoutMs = options.timeoutMs ?? balanceRefreshTimeoutMs();
  const outcomes = await mapWithConcurrency(
    suppliers,
    options.concurrency ?? balanceRefreshConcurrency(),
    (supplier) =>
      refreshSupplierBalance(supplier.id, { force: options.force, timeoutMs }),
  );

  const summary: BalanceRefreshSummary = {
    total: outcomes.length,
    refreshed: outcomes.filter((o) => o.status === "REFRESHED").length,
    skipped: outcomes.filter((o) => o.status.startsWith("SKIPPED")).length,
    failed: outcomes.filter((o) => o.status === "FAILED").length,
    outcomes,
  };

  if (summary.failed > 0) {
    logger.warn(
      {
        total: summary.total,
        refreshed: summary.refreshed,
        skipped: summary.skipped,
        failed: summary.failed,
      },
      "Supplier balance refresh finished with failures",
    );
  }

  return summary;
}

/** Drops the raw profile so the run record stays free of supplier data. */
export function toRefreshRecords(
  outcomes: BalanceRefreshOutcome[],
): BalanceRefreshRecord[] {
  return outcomes.map((outcome) => ({
    supplierId: outcome.supplierId,
    supplierName: outcome.supplierName,
    status: outcome.status,
    balance: outcome.balance,
    error: outcome.error,
    durationMs: outcome.durationMs,
  }));
}
