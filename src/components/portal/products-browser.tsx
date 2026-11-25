"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  LayoutGrid,
  List,
  Loader2,
  Search,
  ChevronLeft,
  ChevronRight,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { toast } from "sonner";
import {
  ProductGrid,
  type CatalogView,
  type ProductItem,
} from "@/components/portal/product-grid";
import {
  CategoryFilterBar,
  type CatalogSort,
  type CategoryItem,
} from "@/components/portal/category-filter-bar";

const PAGE_SIZE = 16;
const VIEW_STORAGE_KEY = "products:view";
const SEARCH_DEBOUNCE_MS = 350;

interface CatalogQuery {
  categoryId?: string;
  search: string;
  sortBy: CatalogSort;
  page: number;
}

interface ProductsBrowserProps {
  categories: CategoryItem[];
  initialProducts: ProductItem[];
  initialTotal: number;
  initialTotalPages: number;
  initialQuery: CatalogQuery;
}

/**
 * Client shell for the catalog.
 *
 * Filters used to be navigation: every pill click wrote `?categoryId=…&sortBy=…`
 * into the address bar and re-rendered the server page. Now the query lives in
 * component state and products are pulled from `/api/products`, so the URL stays
 * `/` while filtering, and the first paint still comes from the server.
 */
export function ProductsBrowser({
  categories,
  initialProducts,
  initialTotal,
  initialTotalPages,
  initialQuery,
}: ProductsBrowserProps) {
  const [query, setQuery] = useState<CatalogQuery>(initialQuery);
  const [searchInput, setSearchInput] = useState(initialQuery.search);
  const [products, setProducts] = useState<ProductItem[]>(initialProducts);
  const [total, setTotal] = useState(initialTotal);
  const [totalPages, setTotalPages] = useState(initialTotalPages);
  const [loading, setLoading] = useState(false);
  const [view, setView] = useState<CatalogView>("grid");

  // The server already rendered this exact combination — do not refetch it.
  const appliedQueryRef = useRef<string>(JSON.stringify(initialQuery));
  const requestIdRef = useRef(0);

  const loadProducts = useCallback(async (next: CatalogQuery) => {
    const requestId = ++requestIdRef.current;
    setLoading(true);

    const params = new URLSearchParams({
      page: String(next.page),
      limit: String(PAGE_SIZE),
      sortBy: next.sortBy,
    });
    if (next.categoryId) params.set("categoryId", next.categoryId);
    if (next.search) params.set("search", next.search);

    try {
      const res = await fetch(`/api/products?${params.toString()}`, {
        cache: "no-store",
      });
      const json = await res.json();
      // A slower earlier request must not overwrite the newest filter result.
      if (requestId !== requestIdRef.current) return;
      if (!res.ok) {
        throw new Error(json?.message || "Không tải được danh sách sản phẩm");
      }

      const data = json.data ?? {};
      setProducts((data.items ?? []) as ProductItem[]);
      setTotal(Number(data.total ?? 0));
      setTotalPages(Number(data.totalPages ?? 0));
    } catch (error) {
      if (requestId === requestIdRef.current) {
        toast.error(
          error instanceof Error
            ? error.message
            : "Không tải được danh sách sản phẩm",
        );
      }
    } finally {
      if (requestId === requestIdRef.current) setLoading(false);
    }
  }, []);

  // Drop any filter query string the page was opened with (deep link, bookmark,
  // browser back) now that the filters live in state.
  useEffect(() => {
    if (window.location.search) {
      window.history.replaceState(null, "", "/");
    }
  }, []);

  useEffect(() => {
    const stored = window.localStorage.getItem(VIEW_STORAGE_KEY);
    if (stored === "list" || stored === "grid") setView(stored);
  }, []);

  useEffect(() => {
    const key = JSON.stringify(query);
    if (key === appliedQueryRef.current) return;
    appliedQueryRef.current = key;
    void loadProducts(query);
  }, [query, loadProducts]);

  // Debounced search: typing should not fire one request per keystroke.
  useEffect(() => {
    const timer = setTimeout(() => {
      const next = searchInput.trim();
      setQuery((prev) =>
        prev.search === next ? prev : { ...prev, search: next, page: 1 },
      );
    }, SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [searchInput]);

  // <CatalogRealtime> calls router.refresh() after a supplier sync. That payload
  // is always the unfiltered first page, so adopt it only when no filter is set —
  // otherwise the freshly synced rows would land on top of an active filter.
  useEffect(() => {
    const isDefaultQuery =
      !query.categoryId &&
      !query.search &&
      query.page === 1 &&
      query.sortBy === "newest";
    if (!isDefaultQuery) return;
    setProducts(initialProducts);
    setTotal(initialTotal);
    setTotalPages(initialTotalPages);
  }, [
    initialProducts,
    initialTotal,
    initialTotalPages,
    query.categoryId,
    query.search,
    query.page,
    query.sortBy,
  ]);

  const selectCategory = (categoryId?: string) =>
    setQuery((prev) => ({ ...prev, categoryId, page: 1 }));

  const selectSort = (sortBy: CatalogSort) =>
    setQuery((prev) => ({ ...prev, sortBy, page: 1 }));

  const changeView = (next: CatalogView) => {
    setView(next);
    window.localStorage.setItem(VIEW_STORAGE_KEY, next);
  };

  const goToPage = (page: number) => {
    setQuery((prev) => (prev.page === page ? prev : { ...prev, page }));
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  const viewToggle = (
    <div
      className="ml-1 inline-flex items-center rounded-lg border bg-card p-0.5"
      role="group"
      aria-label="Kiểu hiển thị"
    >
      <button
        type="button"
        onClick={() => changeView("grid")}
        aria-pressed={view === "grid"}
        title="Xem dạng lưới"
        className={cn(
          "flex h-6 w-7 items-center justify-center rounded-md transition-colors",
          view === "grid"
            ? "bg-primary text-primary-foreground"
            : "text-muted-foreground hover:bg-muted",
        )}
      >
        <LayoutGrid className="h-3.5 w-3.5" />
      </button>
      <button
        type="button"
        onClick={() => changeView("list")}
        aria-pressed={view === "list"}
        title="Xem dạng dòng"
        className={cn(
          "flex h-6 w-7 items-center justify-center rounded-md transition-colors",
          view === "list"
            ? "bg-primary text-primary-foreground"
            : "text-muted-foreground hover:bg-muted",
        )}
      >
        <List className="h-3.5 w-3.5" />
      </button>
    </div>
  );

  return (
    <>
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border-b pb-6">
        <div>
          <h1 className="text-2xl sm:text-3xl font-black">
            Danh sách sản phẩm
          </h1>
          <p className="text-xs text-muted-foreground mt-1">
            {loading ? (
              <span className="inline-flex items-center gap-1">
                <Loader2 className="h-3 w-3 animate-spin" /> Đang lọc…
              </span>
            ) : (
              <>
                Hiển thị {products.length} trên tổng số {total} sản phẩm
              </>
            )}
          </p>
        </div>

        {/* Search */}
        <form
          onSubmit={(event) => {
            event.preventDefault();
            const next = searchInput.trim();
            setQuery((prev) =>
              prev.search === next ? prev : { ...prev, search: next, page: 1 },
            );
          }}
          className="flex items-center gap-2 max-w-sm w-full"
        >
          <div className="relative flex-1">
            <Search className="absolute left-3 top-2.5 h-4 w-4 text-muted-foreground" />
            <Input
              value={searchInput}
              onChange={(event) => setSearchInput(event.target.value)}
              placeholder="Tìm kiếm tài khoản..."
              className="pl-9 h-9 text-xs"
            />
          </div>
          <Button type="submit" size="sm" className="h-9 font-semibold text-xs">
            Tìm
          </Button>
        </form>
      </div>

      <CategoryFilterBar
        categories={categories}
        activeCategoryId={query.categoryId}
        onSelectCategory={selectCategory}
        sortBy={query.sortBy}
        onSelectSort={selectSort}
        trailing={viewToggle}
      />

      <div
        className={cn(
          "transition-opacity duration-200",
          loading && "pointer-events-none opacity-50",
        )}
        aria-busy={loading}
      >
        <ProductGrid initialProducts={products} view={view} />
      </div>

      {totalPages > 1 && (
        <div className="flex flex-wrap items-center justify-center gap-2 pt-6">
          <Button
            variant="outline"
            size="sm"
            className="h-8 w-8 p-0"
            disabled={query.page <= 1 || loading}
            onClick={() => goToPage(query.page - 1)}
            title="Trang trước"
          >
            <ChevronLeft className="h-4 w-4" />
          </Button>

          {Array.from({ length: totalPages }).map((_, idx) => {
            const page = idx + 1;
            return (
              <button
                key={page}
                type="button"
                onClick={() => goToPage(page)}
                className={cn(
                  "h-8 w-8 flex items-center justify-center rounded-lg text-xs font-bold border transition-colors",
                  query.page === page
                    ? "bg-primary text-primary-foreground border-primary"
                    : "hover:bg-muted",
                )}
              >
                {page}
              </button>
            );
          })}

          <Button
            variant="outline"
            size="sm"
            className="h-8 w-8 p-0"
            disabled={query.page >= totalPages || loading}
            onClick={() => goToPage(query.page + 1)}
            title="Trang sau"
          >
            <ChevronRight className="h-4 w-4" />
          </Button>
        </div>
      )}
    </>
  );
}
