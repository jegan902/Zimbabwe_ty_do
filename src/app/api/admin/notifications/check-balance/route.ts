import { NextRequest } from "next/server";
import { requireApiAdmin } from "@/lib/auth/guards";
import { prisma } from "@/lib/utils/db";
import { AppError } from "@/lib/utils/errors";
import { acceptedResponse, successResponse } from "@/lib/utils/response";
import { apiRoute } from "@/lib/utils/route";
import { consumeRateLimit } from "@/lib/security/rate-limit";
import {
  failStaleBalanceCheckRuns,
  findActiveBalanceCheckRun,
  toBalanceCheckRunPayload,
} from "@/lib/jobs/balance-refresh.job";
import {
  balanceRefreshQueueState,
  enqueueBalanceRefresh,
} from "@/lib/queues/balance-refresh.queue";

/**
 * Manual "Kiểm tra số dư" button.
 *
 * POST only enqueues a run and returns 202: refreshing N suppliers means N HTTP
 * calls with a timeout each, which must never sit inside an admin request. The
 * worker (balance-refresh.worker.ts) refreshes the live balances, writes them to
 * SupplierBalance and only then runs the low-balance alert scan.
 *
 * GET reports the run so the UI can poll: the queue consumer may live in another
 * process, where the in-process SSE bus cannot reach the browser.
 *
 * `workerOnline` comes from the queue itself (registered consumers), not from a
 * timer heartbeat, so a job stuck in `waiting` is reported as such.
 */
export const POST = apiRoute(async (request: NextRequest) => {
  const admin = await requireApiAdmin(request);
  await consumeRateLimit("admin-balance-alerts", admin.id, 6, 60);

  // A run nobody picked up must not block the button forever.
  await failStaleBalanceCheckRuns();

  const [active, queue] = await Promise.all([
    findActiveBalanceCheckRun(),
    balanceRefreshQueueState(),
  ]);
  const workerOnline = queue.workers > 0;

  if (active) {
    return acceptedResponse(
      { ...toBalanceCheckRunPayload(active), workerOnline, queue },
      "Đang có lần kiểm tra số dư chạy dở, dùng lại lần đó",
    );
  }

  const run = await prisma.balanceCheckRun.create({
    data: { requestedBy: admin.id, trigger: "MANUAL" },
  });

  let jobId: string;
  try {
    jobId = await enqueueBalanceRefresh(run.id);
  } catch {
    await prisma.balanceCheckRun
      .update({
        where: { id: run.id },
        data: {
          status: "FAILED",
          finishedAt: new Date(),
          errorMessage: "Không kết nối được hàng đợi (Redis).",
        },
      })
      .catch(() => undefined);

    throw new AppError(
      503,
      "QUEUE_UNAVAILABLE",
      "Không kết nối được hàng đợi kiểm tra số dư. Kiểm tra REDIS_URL và tiến trình worker:sync.",
    );
  }

  const updated = await prisma.balanceCheckRun.update({
    where: { id: run.id },
    data: { jobId },
  });

  return acceptedResponse(
    { ...toBalanceCheckRunPayload(updated), workerOnline, queue },
    workerOnline
      ? "Đã xếp hàng kiểm tra số dư, kết quả sẽ tự cập nhật khi worker xong"
      : "Đã xếp hàng nhưng chưa có worker nào nhận — job sẽ nằm chờ tới khi worker khởi động",
  );
});

export const GET = apiRoute(async (request: NextRequest) => {
  await requireApiAdmin(request);

  const runId = request.nextUrl.searchParams.get("runId");
  const [run, queue] = await Promise.all([
    runId
      ? prisma.balanceCheckRun.findUnique({ where: { id: runId } })
      : prisma.balanceCheckRun.findFirst({ orderBy: { createdAt: "desc" } }),
    balanceRefreshQueueState(),
  ]);

  return successResponse({
    run: run ? toBalanceCheckRunPayload(run) : null,
    workerOnline: queue.workers > 0,
    queue,
  });
});
