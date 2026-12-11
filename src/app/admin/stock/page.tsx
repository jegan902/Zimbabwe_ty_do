"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  Database,
  FolderTree,
  Loader2,
  Package,
  Pause,
  Play,
  RefreshCw,
  Search,
  ShoppingCart,
  Upload,
  Wallet,
  XCircle,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { AdminPagination } from "@/components/admin/admin-pagination";
import { FilterCombobox } from "@/components/admin/filter-combobox";
import { useAuth } from "@/components/auth/auth-context";
import { toast } from "sonner";
import {
  ImportStockDialog,
  type CategoryOption,
  type ImportedResult,
  type ImportPreset,
} from "./import-stock-dialog";
import { StockItemsPanel } from "./stock-items-panel";

interface StockProductRow {
  id: string;
  name: string;
  slug: string;
  status: string;
  stock: number | null;
  sellingPrice: string;
  category: { id: string; name: string; slug: string } | null;
  available: number;
  sold: number;
  void: number;
  total: number;
  soldUnits: number;
  revenue: string;
  lastImportAt: string | null;
  lastImportFileName: string | null;
}

interface StockReport {
  items: StockProductRow[];
  totals: {
    available: number;
    sold: number;
    void: number;
    products: number;
    outOfStockProducts: number;
  };
  byCategory: Array<{
    id: string | null;
    name: string;
    available: number;
    sold: number;
  }>;
  pagination: {
    total: number;
    page: number;
    limit: number;
    totalPages: number;
  };
}

function formatNumber(value: number | null | undefined): string {
  return (value ?? 0).toLocaleString("vi-VN");
}

function formatPrice(value: string | number): string {
  return `${Number(value).toLocaleString("vi-VN")} đ`;
}

function formatDateTime(value: string | null): string {
  if (!value) return "—";
  return new Date(value).toLocaleString("vi-VN");
}

export default function AdminStockPage() {
  const { user } = useAuth();
  // Plaintext credentials are SUPERADMIN-only server-side; mirror it in the UI.
  const canReveal = user?.role === "SUPERADMIN";

  const [report, setReport] = useState<StockReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  const [categories, setCategories] = useState<CategoryOption[]>([]);
  const [categoryId, setCategoryId] = useState("");
  const [searchInput, setSearchInput] = useState("");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);

  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [importPreset, setImportPreset] = useState<ImportPreset | null>(null);
  const [togglingId, setTogglingId] = useState<string | null>(null);

  /** Header button opens the full 3-step wizard; a row button preselects the product. */
  const openImport = (preset: ImportPreset | null) => {
    setImportPreset(preset);
    setImportOpen(true);
  };

  const requestRef = useRef(0);

  const loadReport = useCallback(
    async (options?: { silent?: boolean }) => {
      const requestId = ++requestRef.current;
      if (options?.silent) setRefreshing(true);

      try {
        const params = new URLSearchParams({
          page: String(page),
          limit: String(pageSize),
        });
        if (categoryId) params.set("categoryId", categoryId);
        if (search) params.set("search", search);

        const res = await fetch(`/api/admin/stock?${params.toString()}`);
        const json = await res.json();

        // A newer request already landed — drop this payload.
        if (requestId !== requestRef.current) return;
        if (!res.ok) {
          throw new Error(
            json.message || json.error?.message || "Không tải được báo cáo kho",
          );
        }

        setReport(json.data as StockReport);
      } catch (err) {
        if (requestId === requestRef.current) {
          toast.error(
            err instanceof Error ? err.message : "Không tải được báo cáo kho",
          );
        }
      } finally {
        if (requestId === requestRef.current) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [categoryId, search, page, pageSize],
  );

  const loadCategories = useCallback(async () => {
    try {
      const res = await fetch("/api/admin/categories");
      const json = await res.json();
      if (res.ok) setCategories(json.data?.categories ?? []);
    } catch {
      // Filter degrades to "all categories"; not worth a toast.
    }
  }, []);

  useEffect(() => {
    loadCategories();
  }, [loadCategories]);

  useEffect(() => {
    setLoading(true);
    loadReport();
  }, [loadReport]);

  // Debounce the search box so each keystroke is not a query.
  useEffect(() => {
    const timer = setTimeout(() => {
      setSearch(searchInput.trim());
      setPage(1);
    }, 350);
    return () => clearTimeout(timer);
  }, [searchInput]);

  const groups = useMemo(() => {
    const map = new Map<
      string,
      { id: string; name: string; rows: StockProductRow[] }
    >();

    for (const item of report?.items ?? []) {
      const key = item.category?.id ?? "__none__";
      const group =
        map.get(key) ??
        ({
          id: key,
          name: item.category?.name ?? "Chưa phân loại",
          rows: [],
        } as {
          id: string;
          name: string;
          rows: StockProductRow[];
        });
      group.rows.push(item);
      map.set(key, group);
    }

    return [...map.values()];
  }, [report]);

  const handleImported = (
    result: ImportedResult,
    product: { id: string; name: string },
  ) => {
    if (result.imported > 0) {
      setExpandedId(product.id);
      toast.success(
        `Đã nhập ${result.imported.toLocaleString("vi-VN")} tài khoản cho "${product.name}"`,
      );
    }
    loadReport({ silent: true });
  };

  /** Stops or resumes selling a product without leaving the warehouse page. */
  const handleToggleSale = async (product: StockProductRow) => {
    const isStopped = product.status === "INACTIVE";
    const nextStatus = isStopped ? "ACTIVE" : "INACTIVE";

    setTogglingId(product.id);
    try {
      const res = await fetch(`/api/admin/products/${product.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: nextStatus }),
      });
      const json = await res.json();
      if (!res.ok)
        throw new Error(json.message || "Không đổi được trạng thái bán");

      // Gỡ đóng băng không có nghĩa là bán được: hết nguồn cung thì vẫn Hết hàng.
      if (isStopped) {
        if (json.data?.status === "OUT_OF_STOCK") {
          toast.warning(
            `Đã cho cập nhật lại "${product.name}" nhưng đang hết nguồn cung — tự mở bán khi có hàng.`,
          );
        } else {
          toast.success(`Đã mở bán "${product.name}"`);
        }
      } else {
        toast.success(`Đã dừng bán "${product.name}"`);
      }
      await loadReport({ silent: true });
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : "Không đổi được trạng thái bán",
      );
    } finally {
      setTogglingId(null);
    }
  };

  const totals = report?.totals;

  const kpis = [
    {
      label: "Tài khoản còn trong kho",
      value: formatNumber(totals?.available),
      icon: Package,
      tone: "text-emerald-600 bg-emerald-500/10",
      hint: "sẵn sàng bán",
    },
    {
      label: "Đã bán",
      value: formatNumber(totals?.sold),
      icon: ShoppingCart,
      tone: "text-blue-600 bg-blue-500/10",
      hint: "tài khoản đã giao",
    },
    {
      label: "Đã huỷ",
      value: formatNumber(totals?.void),
      icon: XCircle,
      tone: "text-destructive bg-destructive/10",
      hint: "lỗi / trùng lặp",
    },
    {
      label: "Sản phẩm hết hàng",
      value: formatNumber(totals?.outOfStockProducts),
      icon: AlertTriangle,
      tone: "text-amber-600 bg-amber-500/10",
      hint: `/ ${formatNumber(totals?.products)} sản phẩm`,
    },
  ];

  return (
    <div className="space-y-6 max-w-6xl mx-auto">
      {/* Header */}
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-2xl font-black">Kho tài khoản nội bộ</h1>
            {refreshing && (
              <Badge
                variant="outline"
                className="animate-pulse border-primary/30 text-[10px] text-primary"
              >
                Đang cập nhật...
              </Badge>
            )}
          </div>
          <p className="mt-1 text-xs text-muted-foreground">
            Tự nhập tài khoản theo file — mỗi dòng một tài khoản — và theo dõi
            số lượng còn / đã bán theo từng sản phẩm.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <Button
            onClick={() => loadReport({ silent: true })}
            disabled={loading || refreshing}
            variant="outline"
            size="sm"
            className="gap-1.5 text-xs font-bold shadow-xs"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${refreshing ? "animate-spin" : ""}`}
            />
            Làm mới
          </Button>

          <Button
            onClick={() => openImport(null)}
            size="sm"
            className="gap-1.5 text-xs font-bold shadow-sm"
          >
            <Upload className="h-3.5 w-3.5" />
            Nhập kho tài khoản
          </Button>
        </div>
      </div>

      {/* KPI cards */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {kpis.map((kpi) => (
          <div
            key={kpi.label}
            className="rounded-2xl border bg-card p-4 shadow-xs"
          >
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-semibold text-muted-foreground">
                {kpi.label}
              </span>
              <span
                className={`flex h-8 w-8 items-center justify-center rounded-lg ${kpi.tone}`}
              >
                <kpi.icon className="h-4 w-4" />
              </span>
            </div>
            <p className="mt-2 text-2xl font-black">{kpi.value}</p>
            <p className="text-[10px] text-muted-foreground">{kpi.hint}</p>
          </div>
        ))}
      </div>

      {/* Per-category stock overview */}
      {(report?.byCategory?.length ?? 0) > 0 && (
        <div className="rounded-2xl border bg-card p-4 shadow-xs">
          <div className="mb-2 flex items-center gap-2">
            <Database className="h-4 w-4 text-primary" />
            <h3 className="text-sm font-bold">Tồn kho theo thể loại</h3>
          </div>
          {/* One scrollable row: many categories must never push the table down. */}
          <div className="-mx-1 flex gap-1.5 overflow-x-auto px-1 pb-1">
            {report?.byCategory.map((category) => (
              <button
                key={category.id ?? "__none__"}
                type="button"
                onClick={() => {
                  setCategoryId(category.id ?? "");
                  setPage(1);
                }}
                className={`inline-flex shrink-0 items-center gap-2 rounded-lg border px-2.5 py-1.5 text-[11px] transition-colors ${
                  (category.id ?? "") === categoryId
                    ? "border-primary/40 bg-primary/10 font-bold text-primary"
                    : "bg-muted/30 hover:bg-muted"
                }`}
              >
                <span className="max-w-40 truncate font-semibold">
                  {category.name}
                </span>
                <span className="text-emerald-600">
                  còn {formatNumber(category.available)}
                </span>
                <span className="text-muted-foreground">
                  bán {formatNumber(category.sold)}
                </span>
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Filters + table */}
      <div className="rounded-2xl border bg-card p-6 shadow-xs space-y-4">
        <div className="flex flex-col gap-3 border-b pb-3 md:flex-row md:items-center md:justify-between">
          <div>
            <h3 className="text-base font-bold">Sản phẩm trong kho</h3>
            <p className="mt-0.5 text-xs text-muted-foreground">
              Bấm vào một sản phẩm để xem danh sách tài khoản, lịch sử nhập và
              thao tác.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <FilterCombobox
              icon={FolderTree}
              label="Lọc theo thể loại"
              value={categoryId}
              onChange={(val) => {
                setCategoryId(val);
                setPage(1);
              }}
              options={[
                { value: "", label: "Tất cả thể loại" },
                ...categories.map((category) => ({
                  value: category.id,
                  label: category.name,
                })),
              ]}
              className="w-44"
            />

            <div className="relative">
              <Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={searchInput}
                onChange={(event) => setSearchInput(event.target.value)}
                placeholder="Tìm sản phẩm..."
                className="h-8 w-48 pl-7 text-xs"
              />
            </div>
          </div>
        </div>

        {loading && !report ? (
          <div className="flex items-center justify-center py-16">
            <Loader2 className="h-7 w-7 animate-spin text-primary" />
          </div>
        ) : groups.length === 0 ? (
          <div className="space-y-2 py-12 text-center">
            <Database className="mx-auto h-9 w-9 text-muted-foreground/30" />
            <p className="text-xs text-muted-foreground">
              Chưa có sản phẩm nào trong kho tài khoản.
            </p>
            <Button
              size="sm"
              variant="outline"
              onClick={() => openImport(null)}
              className="mt-2 gap-1.5 text-xs font-bold"
            >
              <Upload className="h-3.5 w-3.5" /> Nhập file tài khoản đầu tiên
            </Button>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b bg-muted/40 font-semibold text-muted-foreground">
                  <th className="py-2.5 px-3">Sản phẩm</th>
                  <th className="py-2.5 px-3 text-right">Giá bán</th>
                  <th className="py-2.5 px-3 text-center text-emerald-600">
                    Còn lại
                  </th>
                  <th className="py-2.5 px-3 text-center text-blue-600">
                    Đã bán
                  </th>
                  <th className="py-2.5 px-3 text-center text-destructive">
                    Đã huỷ
                  </th>
                  <th className="py-2.5 px-3 text-center">Tồn hệ thống</th>
                  <th className="py-2.5 px-3 text-right">Doanh thu</th>
                  <th className="py-2.5 px-3">Lần nhập cuối</th>
                  <th
                    className="py-2.5 px-2 text-right"
                    aria-label="Thao tác"
                  />
                </tr>
              </thead>

              {groups.map((group) => (
                <tbody key={group.id} className="divide-y">
                  <tr className="bg-muted/20">
                    <td colSpan={9} className="px-3 py-1.5">
                      <span className="text-[10px] font-black uppercase tracking-wide text-muted-foreground">
                        {group.name}
                      </span>
                      <span className="ml-2 text-[10px] text-muted-foreground/70">
                        {group.rows.length} sản phẩm
                      </span>
                    </td>
                  </tr>

                  {group.rows.map((product) => {
                    const expanded = expandedId === product.id;
                    const outOfStock = product.available === 0;

                    return (
                      <FragmentRows
                        key={product.id}
                        product={product}
                        expanded={expanded}
                        outOfStock={outOfStock}
                        canReveal={canReveal}
                        onToggle={() =>
                          setExpandedId(expanded ? null : product.id)
                        }
                        onChanged={() => loadReport({ silent: true })}
                        onImport={() =>
                          openImport({
                            productId: product.id,
                            productName: product.name,
                            categoryId: product.category?.id ?? null,
                          })
                        }
                        onToggleSale={() => handleToggleSale(product)}
                        toggling={togglingId === product.id}
                      />
                    );
                  })}
                </tbody>
              ))}
            </table>
          </div>
        )}

        {report && report.pagination.total > 0 && (
          <AdminPagination
            page={report.pagination.page}
            totalPages={report.pagination.totalPages}
            total={report.pagination.total}
            pageSize={report.pagination.limit}
            pageSizeOptions={[10, 20, 50, 100]}
            itemLabel="sản phẩm"
            loading={refreshing}
            onPageChange={setPage}
            onPageSizeChange={(size) => {
              setPageSize(size);
              setPage(1);
            }}
            className="-mx-6 -mb-6 mt-1 rounded-b-2xl"
          />
        )}
      </div>

      <p className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
        <Wallet className="h-3.5 w-3.5" />
        Nguồn nội bộ không trừ số dư nhà cung cấp — doanh thu vẫn ghi nhận qua
        đơn SUCCESS / PARTIALLY_FULFILLED.
      </p>

      <ImportStockDialog
        open={importOpen}
        onOpenChange={(next) => {
          setImportOpen(next);
          // Drop the pre-selection once closed so the next open starts clean.
          if (!next) setImportPreset(null);
        }}
        preset={importPreset}
        categories={categories}
        onCategoryCreated={(category) => {
          setCategories((current) => [...current, category]);
          loadCategories();
        }}
        onImported={handleImported}
      />
    </div>
  );
}

/**
 * One product row plus its expandable detail row. Split out so the panel's
 * state (page, filters, dialogs) unmounts when the row collapses.
 */
function FragmentRows({
  product,
  expanded,
  outOfStock,
  canReveal,
  onToggle,
  onChanged,
  onImport,
  onToggleSale,
  toggling,
}: {
  product: StockProductRow;
  expanded: boolean;
  outOfStock: boolean;
  canReveal: boolean;
  onToggle: () => void;
  onChanged: () => void;
  onImport: () => void;
  onToggleSale: () => void;
  toggling: boolean;
}) {
  const isStopped = product.status === "INACTIVE";
  return (
    <>
      <tr
        onClick={onToggle}
        className={`cursor-pointer transition-colors hover:bg-muted/30 ${
          expanded ? "bg-primary/5" : ""
        }`}
      >
        <td className="py-3 px-3">
          <div className="flex items-center gap-2">
            {expanded ? (
              <ChevronDown className="h-3.5 w-3.5 shrink-0 text-primary" />
            ) : (
              <ChevronRight className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
            )}
            <div className="min-w-0">
              <p className="truncate font-bold text-foreground">
                {product.name}
              </p>
              <div className="mt-0.5 flex flex-wrap items-center gap-1.5">
                <span className="font-mono text-[10px] text-muted-foreground">
                  {product.slug}
                </span>
                <Badge
                  variant={
                    product.status === "OUT_OF_STOCK"
                      ? "destructive"
                      : product.status === "ACTIVE"
                        ? "secondary"
                        : "outline"
                  }
                  className="text-[9px]"
                >
                  {product.status === "ACTIVE"
                    ? "Đang bán"
                    : product.status === "OUT_OF_STOCK"
                      ? "Hết hàng"
                      : product.status === "INACTIVE"
                        ? "Đã dừng bán"
                        : product.status}
                </Badge>
              </div>
            </div>
          </div>
        </td>

        <td className="py-3 px-3 text-right font-semibold whitespace-nowrap">
          {formatPrice(product.sellingPrice)}
        </td>

        <td className="py-3 px-3 text-center">
          <span
            className={`inline-flex min-w-10 justify-center rounded-md px-1.5 py-0.5 text-sm font-black ${
              outOfStock
                ? "bg-destructive/10 text-destructive"
                : "bg-emerald-500/10 text-emerald-600"
            }`}
          >
            {formatNumber(product.available)}
          </span>
        </td>

        <td className="py-3 px-3 text-center font-bold text-blue-600">
          {formatNumber(product.sold)}
          {product.soldUnits !== product.sold && (
            <span
              className="ml-1 text-[10px] font-normal text-muted-foreground"
              title="Số đơn đã giao (kể cả khi đơn chỉ giao một phần)"
            >
              ({formatNumber(product.soldUnits)} đơn)
            </span>
          )}
        </td>

        <td className="py-3 px-3 text-center font-semibold text-muted-foreground">
          {formatNumber(product.void)}
        </td>

        <td className="py-3 px-3 text-center">
          <span
            className={`font-mono text-[11px] ${
              product.stock !== null && product.stock !== product.available
                ? "font-bold text-amber-600"
                : "text-muted-foreground"
            }`}
            title={
              product.stock !== null && product.stock !== product.available
                ? "Lệch với kho tài khoản (đang có đơn xử lý dở hoặc cần đối soát)"
                : undefined
            }
          >
            {product.stock ?? "∞"}
          </span>
        </td>

        <td className="py-3 px-3 text-right font-semibold whitespace-nowrap">
          {formatPrice(product.revenue)}
        </td>

        <td className="py-3 px-3">
          <p className="max-w-40 truncate font-mono text-[10px] text-muted-foreground">
            {product.lastImportFileName || "—"}
          </p>
          <p className="text-[10px] text-muted-foreground/70">
            {formatDateTime(product.lastImportAt)}
          </p>
        </td>

        <td className="py-3 px-2">
          <div className="flex items-center justify-end gap-1">
            <Button
              size="sm"
              variant="ghost"
              onClick={(event) => {
                event.stopPropagation();
                onToggleSale();
              }}
              disabled={toggling}
              className={`h-6 gap-1 px-1.5 text-[10px] font-bold whitespace-nowrap ${
                isStopped
                  ? "text-emerald-600 hover:text-emerald-700"
                  : "text-destructive hover:text-destructive"
              }`}
              title={
                isStopped
                  ? "Cho khách mua lại sản phẩm"
                  : "Tạm ngừng bán sản phẩm"
              }
            >
              {toggling ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : isStopped ? (
                <Play className="h-3 w-3" />
              ) : (
                <Pause className="h-3 w-3" />
              )}
              {isStopped ? "Mở bán" : "Dừng bán"}
            </Button>

            <Button
              size="sm"
              variant="outline"
              onClick={(event) => {
                // The row itself toggles the detail panel; keep that closed.
                event.stopPropagation();
                onImport();
              }}
              className="h-6 gap-1 px-1.5 text-[10px] font-bold whitespace-nowrap"
              title="Nhập thêm tài khoản cho sản phẩm này"
            >
              <Upload className="h-3 w-3" /> Nhập hàng
            </Button>
            {expanded ? (
              <ChevronDown className="h-3.5 w-3.5 text-primary" />
            ) : (
              <ChevronRight className="h-3.5 w-3.5 text-muted-foreground" />
            )}
          </div>
        </td>
      </tr>

      {expanded && (
        <tr>
          <td colSpan={9} className="px-3 pb-3 pt-0">
            <StockItemsPanel
              productId={product.id}
              canReveal={canReveal}
              onChanged={onChanged}
            />
          </td>
        </tr>
      )}
    </>
  );
}
