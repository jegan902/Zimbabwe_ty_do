"use client";

import {
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  Loader2,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

type PageToken = number | "gap";

/**
 * First page, last page, neighbours of the current one, and a gap marker where
 * numbers are skipped. `page 7 / 12` → `1 … 6 [7] 8 … 12`.
 */
function buildPageWindow(
  page: number,
  totalPages: number,
  span = 1,
): PageToken[] {
  const wanted = new Set<number>([1, totalPages]);
  for (let p = page - span; p <= page + span; p += 1) {
    if (p >= 1 && p <= totalPages) wanted.add(p);
  }

  const sorted = Array.from(wanted).sort((a, b) => a - b);
  const tokens: PageToken[] = [];

  sorted.forEach((value, index) => {
    const previous = sorted[index - 1];
    if (previous !== undefined) {
      // Only one number is missing — print it instead of an ellipsis.
      if (value - previous === 2) tokens.push(previous + 1);
      else if (value - previous > 2) tokens.push("gap");
    }
    tokens.push(value);
  });

  return tokens;
}

export interface AdminPaginationProps {
  page: number;
  totalPages: number;
  /** Total rows across all pages, used for the "x–y / total" label. */
  total: number;
  pageSize: number;
  onPageChange: (page: number) => void;
  onPageSizeChange?: (pageSize: number) => void;
  pageSizeOptions?: number[];
  /** Vietnamese noun for the row count, e.g. "đơn hàng". */
  itemLabel?: string;
  loading?: boolean;
  className?: string;
}

/**
 * Footer strip shared by every paginated admin table, so "how many rows / which
 * page" looks identical on orders, deposits, users and products.
 */
export function AdminPagination({
  page,
  totalPages,
  total,
  pageSize,
  onPageChange,
  onPageSizeChange,
  pageSizeOptions = [10, 15, 25, 50],
  itemLabel = "mục",
  loading = false,
  className,
}: AdminPaginationProps) {
  const lastPage = Math.max(1, totalPages);
  const from = total === 0 ? 0 : (page - 1) * pageSize + 1;
  const to = Math.min(page * pageSize, total);
  const tokens = buildPageWindow(page, lastPage);

  const go = (next: number) => {
    const target = Math.min(lastPage, Math.max(1, next));
    if (target !== page) onPageChange(target);
  };

  return (
    <div
      className={cn(
        "flex flex-wrap items-center justify-between gap-x-3 gap-y-2 border-t bg-muted/20 px-4 py-2.5 text-[11px] text-muted-foreground",
        className,
      )}
    >
      <div className="flex flex-wrap items-center gap-2">
        <span>
          Hiển thị{" "}
          <strong className="font-bold text-foreground">
            {from}–{to}
          </strong>{" "}
          /{" "}
          <strong className="font-bold text-foreground">
            {total.toLocaleString("vi-VN")}
          </strong>{" "}
          {itemLabel}
        </span>

        {onPageSizeChange && (
          <select
            value={pageSize}
            onChange={(event) => onPageSizeChange(Number(event.target.value))}
            aria-label="Số dòng mỗi trang"
            title="Số dòng mỗi trang"
            className="h-6 cursor-pointer rounded-md border bg-background px-1 text-[11px] font-semibold text-foreground"
          >
            {pageSizeOptions.map((size) => (
              <option key={size} value={size}>
                {size} / trang
              </option>
            ))}
          </select>
        )}

        {loading && (
          <Loader2 className="h-3 w-3 animate-spin text-primary" aria-hidden />
        )}
      </div>

      <nav aria-label="Phân trang" className="flex items-center gap-0.5">
        <Button
          variant="ghost"
          size="sm"
          onClick={() => go(1)}
          disabled={page <= 1}
          className="h-7 w-7 p-0"
          title="Trang đầu"
        >
          <ChevronsLeft className="h-3.5 w-3.5" />
        </Button>

        <Button
          variant="outline"
          size="sm"
          onClick={() => go(page - 1)}
          disabled={page <= 1}
          className="h-7 gap-1 px-2 text-[11px] font-semibold"
        >
          <ChevronLeft className="h-3.5 w-3.5" /> Trước
        </Button>

        {tokens.map((token, index) =>
          token === "gap" ? (
            <span key={`gap-${index}`} className="px-1">
              …
            </span>
          ) : (
            <button
              key={token}
              type="button"
              onClick={() => go(token)}
              aria-current={token === page ? "page" : undefined}
              className={cn(
                "hidden h-7 min-w-7 items-center justify-center rounded-md border px-1.5 text-[11px] font-bold transition-colors sm:inline-flex",
                token === page
                  ? "border-primary bg-primary text-primary-foreground"
                  : "bg-background text-muted-foreground hover:bg-muted hover:text-foreground",
              )}
            >
              {token}
            </button>
          ),
        )}

        <Button
          variant="outline"
          size="sm"
          onClick={() => go(page + 1)}
          disabled={page >= lastPage}
          className="h-7 gap-1 px-2 text-[11px] font-semibold"
        >
          Sau <ChevronRight className="h-3.5 w-3.5" />
        </Button>

        <Button
          variant="ghost"
          size="sm"
          onClick={() => go(lastPage)}
          disabled={page >= lastPage}
          className="h-7 w-7 p-0"
          title="Trang cuối"
        >
          <ChevronsRight className="h-3.5 w-3.5" />
        </Button>
      </nav>
    </div>
  );
}
