-- "Kiểm tra số dư" used to fan out supplier HTTP calls inside the admin request,
-- which does not survive more than a handful of suppliers (each call can take up
-- to timeoutMs and the browser waits on all of them). The request now only
-- enqueues a run; a queue worker performs the fan-out and the alert scan, and
-- this table is the durable record of what actually happened.
CREATE TYPE "BalanceCheckStatus" AS ENUM ('QUEUED', 'RUNNING', 'COMPLETED', 'FAILED');

CREATE TABLE "BalanceCheckRun" (
    "id" TEXT NOT NULL,
    "status" "BalanceCheckStatus" NOT NULL DEFAULT 'QUEUED',
    "trigger" TEXT NOT NULL DEFAULT 'MANUAL',
    "requestedBy" TEXT,
    "jobId" TEXT,
    "refreshTotal" INTEGER NOT NULL DEFAULT 0,
    "refreshed" INTEGER NOT NULL DEFAULT 0,
    "refreshSkipped" INTEGER NOT NULL DEFAULT 0,
    "refreshFailed" INTEGER NOT NULL DEFAULT 0,
    "checked" INTEGER NOT NULL DEFAULT 0,
    "eligible" INTEGER NOT NULL DEFAULT 0,
    "alerted" INTEGER NOT NULL DEFAULT 0,
    "suppressed" INTEGER NOT NULL DEFAULT 0,
    "skipped" INTEGER NOT NULL DEFAULT 0,
    "failed" INTEGER NOT NULL DEFAULT 0,
    "recovered" INTEGER NOT NULL DEFAULT 0,
    "details" JSONB,
    "errorMessage" TEXT,
    "startedAt" TIMESTAMP(3),
    "finishedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "BalanceCheckRun_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "BalanceCheckRun_status_idx" ON "BalanceCheckRun"("status");
CREATE INDEX "BalanceCheckRun_createdAt_idx" ON "BalanceCheckRun"("createdAt");
