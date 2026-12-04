import { getCategories, getProducts } from "@/lib/services/catalog.service";
import { CatalogRealtime } from "@/components/portal/catalog-realtime";
import { ProductsBrowser } from "@/components/portal/products-browser";
import type { CatalogSort } from "@/components/portal/category-filter-bar";

export const dynamic = "force-dynamic";

const SORT_VALUES: CatalogSort[] = ["newest", "price_asc", "price_desc"];
const PAGE_SIZE = 16;

/**
 * The catalog IS the home page: there is no separate landing page.
 *
 * The catalog renders server-side once, then hands over to <ProductsBrowser>.
 * Deep links like `/?categoryId=…` are still honoured for the first render, but
 * the client drops the query string right after hydration: filters are component
 * state, so the address bar stays a clean `/`.
 */
export default async function HomePage({
  searchParams,
}: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  const params = await searchParams;

  const rawPage =
    typeof params.page === "string" ? parseInt(params.page, 10) : 1;
  const page = Number.isFinite(rawPage) && rawPage > 0 ? rawPage : 1;
  const categoryId =
    typeof params.categoryId === "string" ? params.categoryId : undefined;
  const search = typeof params.search === "string" ? params.search : undefined;
  const sortParam =
    typeof params.sortBy === "string" ? params.sortBy : undefined;
  const sortBy: CatalogSort = SORT_VALUES.includes(sortParam as CatalogSort)
    ? (sortParam as CatalogSort)
    : "newest";

  const [categories, data] = await Promise.all([
    getCategories(),
    getProducts({
      page,
      limit: PAGE_SIZE,
      categoryId,
      search,
      sortBy,
      status: "ACTIVE",
    }),
  ]);

  return (
    <div className="container mx-auto px-4 py-8 sm:px-8 space-y-6">
      <CatalogRealtime />
      <ProductsBrowser
        categories={categories}
        initialProducts={data.items}
        initialTotal={data.total}
        initialTotalPages={data.totalPages}
        initialQuery={{ categoryId, search: search ?? "", sortBy, page }}
      />
    </div>
  );
}
