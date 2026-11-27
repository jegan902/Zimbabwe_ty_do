-- Composite indexes for the queries that run on every request under load.
--
-- Every index below replaces a "scan a whole table per request" path with an
-- index range scan. They are additive: no column changes, no data rewrite.
--
-- NOTE for large production tables: `CREATE INDEX` takes a SHARE lock and blocks
-- writes for the duration of the build. If `Order` / `WalletTransaction` are
-- already large, run the statements with `CONCURRENTLY` outside a transaction
-- (psql), then `prisma migrate resolve --applied <migration_name>`.

-- Order: reconciliation scans in-flight orders by age, customer list is newest-first.
CREATE INDEX "Order_status_updatedAt_idx" ON "Order"("status", "updatedAt");
CREATE INDEX "Order_userId_createdAt_idx" ON "Order"("userId", "createdAt");

-- PaymentTransaction: housekeeping expires stale intents; reconciliation re-reads verified ones.
CREATE INDEX "PaymentTransaction_status_expiresAt_idx" ON "PaymentTransaction"("status", "expiresAt");
CREATE INDEX "PaymentTransaction_status_verifiedAt_idx" ON "PaymentTransaction"("status", "verifiedAt");

-- WalletTransaction: wallet history per wallet; reconciliation's "already credited?" probe.
CREATE INDEX "WalletTransaction_walletId_createdAt_idx" ON "WalletTransaction"("walletId", "createdAt");
CREATE INDEX "WalletTransaction_referenceId_transactionType_idx" ON "WalletTransaction"("referenceId", "transactionType");

-- Product: storefront browse = status filter + default sort, or status + category.
CREATE INDEX "Product_status_sortOrder_idx" ON "Product"("status", "sortOrder");
CREATE INDEX "Product_status_categoryId_idx" ON "Product"("status", "categoryId");

-- PaymentWebhook: retention sweep deletes processed rows older than N days.
CREATE INDEX "PaymentWebhook_processed_createdAt_idx" ON "PaymentWebhook"("processed", "createdAt");
