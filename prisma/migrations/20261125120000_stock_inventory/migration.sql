-- Internal stock: accounts the operator owns, uploaded by the admin and handed
-- out by the "internal" supplier adapter. Stored ciphertext only; `dataHash`
-- (HMAC) makes re-uploading the same account a no-op instead of a duplicate.
CREATE TYPE "StockItemStatus" AS ENUM ('AVAILABLE', 'SOLD', 'VOID');
CREATE TYPE "StockImportStatus" AS ENUM ('IMPORTING', 'COMPLETED', 'PARTIAL', 'FAILED');

CREATE TABLE "StockImportBatch" (
    "id" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "fileName" TEXT,
    "importedBy" TEXT,
    "totalLines" INTEGER NOT NULL DEFAULT 0,
    "imported" INTEGER NOT NULL DEFAULT 0,
    "duplicates" INTEGER NOT NULL DEFAULT 0,
    "invalid" INTEGER NOT NULL DEFAULT 0,
    "status" "StockImportStatus" NOT NULL DEFAULT 'IMPORTING',
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),

    CONSTRAINT "StockImportBatch_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ProductStockItem" (
    "id" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "batchId" TEXT NOT NULL,
    "dataHash" TEXT NOT NULL,
    "encryptedData" TEXT NOT NULL,
    "status" "StockItemStatus" NOT NULL DEFAULT 'AVAILABLE',
    "orderId" TEXT,
    "orderCode" TEXT,
    "soldAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProductStockItem_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "ProductStockItem_productId_dataHash_key" ON "ProductStockItem"("productId", "dataHash");
CREATE INDEX "ProductStockItem_productId_status_createdAt_idx" ON "ProductStockItem"("productId", "status", "createdAt");
CREATE INDEX "ProductStockItem_orderId_idx" ON "ProductStockItem"("orderId");
CREATE INDEX "ProductStockItem_batchId_idx" ON "ProductStockItem"("batchId");
CREATE INDEX "ProductStockItem_createdAt_idx" ON "ProductStockItem"("createdAt");
CREATE INDEX "StockImportBatch_productId_createdAt_idx" ON "StockImportBatch"("productId", "createdAt");
CREATE INDEX "StockImportBatch_status_idx" ON "StockImportBatch"("status");

ALTER TABLE "StockImportBatch" ADD CONSTRAINT "StockImportBatch_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ProductStockItem" ADD CONSTRAINT "ProductStockItem_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ProductStockItem" ADD CONSTRAINT "ProductStockItem_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "StockImportBatch"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ProductStockItem" ADD CONSTRAINT "ProductStockItem_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE SET NULL ON UPDATE CASCADE;
