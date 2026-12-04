import { Queue } from "bullmq";
import type { JobsOptions } from "bullmq";
import { queueConnection } from "./connection";

/**
 * Queue for the admin "Kiểm tra số dư" action.
 *
 * The HTTP route only enqueues; the worker (src/lib/jobs/balance-refresh.worker.ts)
 * performs the supplier fan-out and the alert scan. That keeps the request
 * latency flat no matter how many suppliers exist, and a slow or dead supplier
 * can no longer hold an admin request open.
 */

export const BALANCE_REFRESH_QUEUE = "supplier-balance-refresh";
export const BALANCE_REFRESH_JOB = "refresh-and-alert";

/** One job per run: retrying the job re-runs the whole pipeline. */
const JOB_OPTIONS: JobsOptions = {
  attempts: 1,
  removeOnComplete: { count: 50, age: 3600 },
  removeOnFail: { count: 50, age: 24 * 3600 },
};

const globalForQueue = globalThis as unknown as {
  balanceRefreshQueue?: Queue;
};

export function getBalanceRefreshQueue(): Queue {
  if (!globalForQueue.balanceRefreshQueue) {
    globalForQueue.balanceRefreshQueue = new Queue(BALANCE_REFRESH_QUEUE, {
      connection: queueConnection(),
      defaultJobOptions: JOB_OPTIONS,
    });
  }
  return globalForQueue.balanceRefreshQueue;
}

/**
 * `jobId` mirrors the run id so a double submit cannot fan out twice: BullMQ
 * ignores an add with an id that is still active.
 */
export async function enqueueBalanceRefresh(runId: string): Promise<string> {
  const job = await getBalanceRefreshQueue().add(
    BALANCE_REFRESH_JOB,
    { runId },
    { jobId: `balance-run-${runId}` },
  );
  return String(job.id);
}

/**
 * Queue state for the admin UI. `workers` is the only honest answer to "is
 * anything consuming this queue?" — a job can sit in `waiting` forever when no
 * consumer is registered.
 */
export async function balanceRefreshQueueState(): Promise<{
  waiting: number;
  active: number;
  workers: number;
}> {
  try {
    const queue = getBalanceRefreshQueue();
    const [waiting, active, workers] = await Promise.all([
      queue.getWaitingCount(),
      queue.getActiveCount(),
      queue.getWorkers(),
    ]);
    return { waiting, active, workers: workers.length };
  } catch {
    return { waiting: 0, active: 0, workers: 0 };
  }
}
