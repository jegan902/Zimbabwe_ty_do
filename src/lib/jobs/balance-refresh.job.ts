import { Prisma } from "@prisma/client";
import type { BalanceCheckRun } from "@prisma/client";
import { prisma } from "@/lib/utils/db";
import logger from "@/lib/utils/logger";
import { pushEvent } from "@/lib/realtime/bus";
import { checkSupplierBalancesAndAlert } from "@/lib/services/notification.service";
import {
  refreshSupplierBalances,
  toRefreshRecords,
  type BalanceRefreshRecord,
} from "@/lib/services/supplier-balance.service";

/**
 * One "Kiểm tra số dư" run: refresh every supplier balance from its live API,
 * then run the low-balance alert scan on the freshly written values.
 *
 * The two phases are deliberately separate: the alert decision must never be
 * skipped because one supplier API was down, and a refresh failure must never be
 * hidden behind "no alert needed".
 */

/** Runs stuck this long are reported as failed instead of blocking new submits. */
export const STALE_BALANCE_CHECK_MINUTES = 10;

export async function findActiveBalanceCheckRun(): Promise<BalanceCheckRun | null> {
  return prisma.balanceCheckRun.findFirst({
    where: { status: { in: ["QUEUED", "RUNNING"] } },
    orderBy: { createdAt: "desc" },
  });
}

/**
 * A QUEUED run whose worker never picked it up (worker not running, Redis
 * restarted) would otherwise look like "still checking" forever.
 */
export async function failStaleBalanceCheckRuns(
  maxAgeMinutes = STALE_BALANCE_CHECK_MINUTES,
): Promise<number> {
  const cutoff = new Date(Date.now() - maxAgeMinutes * 60_000);
  const result = await prisma.balanceCheckRun.updateMany({
    where: {
      status: { in: ["QUEUED", "RUNNING"] },
      createdAt: { lt: cutoff },
    },
    data: {
      status: "FAILED",
      errorMessage:
        "Worker không xử lý kịp yêu cầu (quá 10 phút). Kiểm tra worker:sync và Redis.",
      finishedAt: new Date(),
    },
  });

  if (result.count > 0) {
    logger.warn(
      { count: result.count },
      "Marked stale balance check runs as failed",
    );
  }

  return result.count;
}

export async function processBalanceCheckRun(runId: string): Promise<void> {
  const run = await prisma.balanceCheckRun.findUnique({ where: { id: runId } });
  if (!run) {
    throw new Error(`Lần kiểm tra số dư ${runId} không tồn tại`);
  }
  // BullMQ may deliver the same job again after a worker restart.
  if (run.status === "COMPLETED") return;

  await prisma.balanceCheckRun.update({
    where: { id: runId },
    data: { status: "RUNNING", startedAt: new Date(), errorMessage: null },
  });

  const startedAt = Date.now();

  try {
    const refresh = await refreshSupplierBalances({ force: true });
    const alert = await checkSupplierBalancesAndAlert();
    const finishedAt = new Date();

    await prisma.balanceCheckRun.update({
      where: { id: runId },
      data: {
        status: "COMPLETED",
        refreshTotal: refresh.total,
        refreshed: refresh.refreshed,
        refreshSkipped: refresh.skipped,
        refreshFailed: refresh.failed,
        checked: alert.checked,
        eligible: alert.eligible,
        alerted: alert.alerted,
        suppressed: alert.suppressed,
        skipped: alert.skipped,
        failed: alert.failed,
        recovered: alert.recovered,
        details: toRefreshRecords(
          refresh.outcomes,
        ) as unknown as Prisma.InputJsonValue,
        finishedAt,
      },
    });

    pushEvent({
      type: "balance.check.finished",
      payload: {
        runId,
        status: "COMPLETED",
        durationMs: Date.now() - startedAt,
        refreshed: refresh.refreshed,
        alerted: alert.alerted,
      },
    });

    logger.info(
      {
        runId,
        durationMs: Date.now() - startedAt,
        refresh: {
          total: refresh.total,
          refreshed: refresh.refreshed,
          skipped: refresh.skipped,
          failed: refresh.failed,
        },
        alert,
      },
      "Balance check run completed",
    );
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Kiểm tra số dư thất bại";

    logger.error({ err: error, runId }, "Balance check run failed");

    await prisma.balanceCheckRun
      .update({
        where: { id: runId },
        data: {
          status: "FAILED",
          errorMessage: message.slice(0, 500),
          finishedAt: new Date(),
        },
      })
      .catch(() => undefined);

    pushEvent({
      type: "balance.check.finished",
      payload: { runId, status: "FAILED", error: message },
    });

    throw error;
  }
}

export interface BalanceCheckRunPayload {
  id: string;
  status: string;
  trigger: string;
  message: string;
  refresh: {
    total: number;
    refreshed: number;
    skipped: number;
    failed: number;
  };
  alert: {
    checked: number;
    eligible: number;
    alerted: number;
    suppressed: number;
    skipped: number;
    failed: number;
    recovered: number;
  };
  details: BalanceRefreshRecord[];
  errorMessage: string | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
}

/**
 * Turns a run row into the sentence the admin actually needs. The UI used to say
 * "không có nhà cung cấp nào cần cảnh báo" for every outcome, which is exactly
 * how a suppressed (already warned) supplier looked like "nothing happened".
 */
export function describeBalanceCheckRun(run: BalanceCheckRun): string {
  if (run.status === "QUEUED")
    return "Đã xếp hàng kiểm tra số dư, chờ worker xử lý…";
  if (run.status === "RUNNING") return "Đang làm mới số dư từ nhà cung cấp…";
  if (run.status === "FAILED") {
    return run.errorMessage || "Kiểm tra số dư thất bại";
  }

  const parts: string[] = [];

  if (run.refreshTotal > 0) {
    parts.push(`Làm mới ${run.refreshed}/${run.refreshTotal} NCC`);
    if (run.refreshFailed > 0)
      parts.push(`${run.refreshFailed} NCC lỗi kết nối`);
    if (run.refreshSkipped > 0) parts.push(`${run.refreshSkipped} NCC bỏ qua`);
  }

  if (run.alerted > 0) {
    parts.push(`đã gửi ${run.alerted} email cảnh báo`);
  } else if (run.skipped > 0) {
    parts.push(
      `${run.skipped} NCC dưới ngưỡng nhưng chưa cấu hình SMTP/người nhận`,
    );
  } else if (run.suppressed > 0) {
    parts.push(
      `${run.suppressed} NCC dưới ngưỡng nhưng đang trong thời gian chờ nhắc lại`,
    );
  } else if (run.eligible > 0) {
    parts.push("không NCC nào dưới ngưỡng");
  }

  return parts.join(" · ") || "Không có nhà cung cấp nào để kiểm tra";
}

export function toBalanceCheckRunPayload(
  run: BalanceCheckRun,
): BalanceCheckRunPayload {
  return {
    id: run.id,
    status: run.status,
    trigger: run.trigger,
    message: describeBalanceCheckRun(run),
    refresh: {
      total: run.refreshTotal,
      refreshed: run.refreshed,
      skipped: run.refreshSkipped,
      failed: run.refreshFailed,
    },
    alert: {
      checked: run.checked,
      eligible: run.eligible,
      alerted: run.alerted,
      suppressed: run.suppressed,
      skipped: run.skipped,
      failed: run.failed,
      recovered: run.recovered,
    },
    details: Array.isArray(run.details)
      ? (run.details as unknown as BalanceRefreshRecord[])
      : [],
    errorMessage: run.errorMessage,
    createdAt: run.createdAt.toISOString(),
    startedAt: run.startedAt?.toISOString() ?? null,
    finishedAt: run.finishedAt?.toISOString() ?? null,
  };
}
