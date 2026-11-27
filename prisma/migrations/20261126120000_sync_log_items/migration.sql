-- Per-SKU trail for a sync run so the admin detail view can answer "what did
-- this run actually change". Only changed SKUs are written; untouched products
-- stay counted on the parent SupplierSyncLog row only.
CREATE TYPE "SyncItemKind" AS ENUM ('NEW', 'UPDATED', 'DEACTIVATED', 'FAILED');

CREATE TABLE "SupplierSyncLogItem" (
    "id" TEXT NOT NULL,
    "logId" TEXT NOT NULL,
    "productId" TEXT,
    "supplierProductId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "kind" "SyncItemKind" NOT NULL,
    "detail" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SupplierSyncLogItem_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "SupplierSyncLogItem_logId_kind_idx" ON "SupplierSyncLogItem"("logId", "kind");
CREATE INDEX "SupplierSyncLogItem_createdAt_idx" ON "SupplierSyncLogItem"("createdAt");

ALTER TABLE "SupplierSyncLogItem" ADD CONSTRAINT "SupplierSyncLogItem_logId_fkey" FOREIGN KEY ("logId") REFERENCES "SupplierSyncLog"("id") ON DELETE CASCADE ON UPDATE CASCADE;
