-- Trigram index for the storefront search.
--
-- `getProducts` filters with `name contains <q> mode: insensitive`, which is
-- `name ILIKE '%q%'` in SQL — a leading wildcard, so a B-tree index can never be
-- used and every search is a sequential scan. `pg_trgm` + a GIN index on
-- `gin_trgm_ops` is what makes ILIKE with wildcards indexable.
--
-- The extension has to exist before the operator class can be referenced, and
-- Prisma migrations cannot declare extensions, so both statements live here.
-- The index is also declared in prisma/schema.prisma (`type: Gin` + `ops`), so
-- `prisma migrate diff` keeps checking it against the schema.

CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE INDEX IF NOT EXISTS "Product_name_idx" ON "Product" USING GIN ("name" gin_trgm_ops);
