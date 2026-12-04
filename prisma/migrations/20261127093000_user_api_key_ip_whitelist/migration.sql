-- Reconcile "User" with prisma/schema.prisma.
--
-- The model dropped `username` / `phone` / `avatar` (the app derives `username`
-- from `email` when building sessions) and added `apiKey` / `ipWhitelist` in
-- commit 2f35e1f, but no migration was generated. Every `user.*` query therefore
-- failed with P2022 (`The column User.apiKey does not exist in the current
-- database`) and inserts failed the NOT NULL constraint on `username`.

-- DropIndex
DROP INDEX "User_username_idx";

-- DropIndex
DROP INDEX "User_username_key";

-- AlterTable
ALTER TABLE "User" DROP COLUMN "avatar",
DROP COLUMN "phone",
DROP COLUMN "username",
ADD COLUMN     "apiKey" TEXT,
ADD COLUMN     "ipWhitelist" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "User_apiKey_key" ON "User"("apiKey");

-- CreateIndex
CREATE INDEX "User_apiKey_idx" ON "User"("apiKey");
