import { Worker } from "bullmq";
import logger from "@/lib/utils/logger";
import { BALANCE_REFRESH_QUEUE } from "@/lib/queues/balance-refresh.queue";
import { queueConnection } from "@/lib/queues/connection";
import { processBalanceCheckRun } from "./balance-refresh.job";

/**
 * Consumer for the balance-refresh queue.
 *
 * Safe to start from several processes: BullMQ hands each job to exactly one
 * worker, so an extra instance raises throughput instead of double-scanning
 * suppliers (unlike the timer-based scheduler).
 *
 * `concurrency` is 1 job by default because a single job already fans out over
 * every supplier with its own bounded window. Raise it only if several admins
 * need to check different suppliers at the same time.
 */

const globalForWorker = globalThis as unknown as {
  balanceRefreshWorker?: Worker;
};

export interface StartBalanceRefreshWorkerOptions {
  /** Start even when SYNC_WORKER_ENABLED=false (standalone `worker:sync`). */
  ignoreEnvFlag?: boolean;
  concurrency?: number;
}

export function startBalanceRefreshWorker(
  options: StartBalanceRefreshWorkerOptions = {},
): Worker | null {
  if (!options.ignoreEnvFlag) {
    const enabled = (process.env.SYNC_WORKER_ENABLED ?? "true").toLowerCase();
    if (["0", "false", "no", "off"].includes(enabled)) return null;
  }

  if (globalForWorker.balanceRefreshWorker) {
    return globalForWorker.balanceRefreshWorker;
  }

  const concurrency = Math.max(
    1,
    options.concurrency ??
      Number(process.env.BALANCE_REFRESH_WORKER_CONCURRENCY || 1),
  );

  const worker = new Worker(
    BALANCE_REFRESH_QUEUE,
    async (job) => {
      const runId = (job.data as { runId?: string } | undefined)?.runId;
      if (!runId) throw new Error("Job kiểm tra số dư thiếu runId");
      await processBalanceCheckRun(runId);
    },
    { connection: queueConnection(), concurrency },
  );

  worker.on("failed", (job, error) => {
    logger.error(
      { err: error, jobId: job?.id, runId: job?.data?.runId },
      "Balance refresh job failed",
    );
  });

  worker.on("error", (error) => {
    // Redis outages land here; BullMQ keeps retrying with backoff.
    logger.error({ err: error }, "Balance refresh worker error");
  });

  globalForWorker.balanceRefreshWorker = worker;
  logger.info(
    { queue: BALANCE_REFRESH_QUEUE, concurrency },
    "Balance refresh queue worker started",
  );

  return worker;
}
