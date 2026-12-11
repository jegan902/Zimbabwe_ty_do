"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  CheckCircle2,
  CirclePause,
  FolderTree,
  Layers,
  Loader2,
  Package,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Tags,
  Trash2,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { AdminPagination } from "@/components/admin/admin-pagination";
import { FilterCombobox } from "@/components/admin/filter-combobox";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { formatDateTime } from "@/lib/utils/format";
import { slugify } from "@/lib/utils/slug";

interface CategoryItem {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  icon: string | null;
  image: string | null;
  sortOrder: number;
  status: string;
  createdAt: string;
  updatedAt: string;
  _count: { products: number; supplierProducts: number };
}

type SortMode = "custom" | "name" | "products";

interface CategoryForm {
  name: string;
  description: string;
  icon: string;
  sortOrder: string;
  status: "ACTIVE" | "INACTIVE";
}

const EMPTY_FORM: CategoryForm = {
  name: "",
  description: "",
  icon: "",
  sortOrder: "0",
  status: "ACTIVE",
};

/** Categories are a short list, so ordering/filtering stays client-side. */
const PAGE_SIZE_DEFAULT = 15;

export default function AdminCategoriesPage() {
  const [categories, setCategories] = useState<CategoryItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [actionId, setActionId] = useState<string | null>(null);

  // Filters
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("ALL");
  const [sortMode, setSortMode] = useState<SortMode>("custom");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(PAGE_SIZE_DEFAULT);

  // Create / edit dialog
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState<CategoryItem | null>(null);
  const [form, setForm] = useState<CategoryForm>(EMPTY_FORM);
  const [saving, setSaving] = useState(false);

  const fetchCategories = useCallback(
    async (options?: { silent?: boolean }) => {
      if (options?.silent) setIsRefreshing(true);
      else setLoading(true);

      try {
        const res = await fetch("/api/admin/categories");
        const json = await res.json();
        if (!res.ok) throw new Error(json.message || "Không tải được thể loại");
        setCategories(json.data?.categories ?? []);
      } catch (err) {
        toast.error(
          err instanceof Error ? err.message : "Không tải được thể loại",
        );
      } finally {
        setLoading(false);
        setIsRefreshing(false);
      }
    },
    [],
  );

  useEffect(() => {
    fetchCategories();
  }, [fetchCategories]);

  /* ------------------------------------------------------------------ stats */

  const metrics = useMemo(() => {
    const active = categories.filter((c) => c.status === "ACTIVE").length;
    const products = categories.reduce((sum, c) => sum + c._count.products, 0);
    return {
      total: categories.length,
      active,
      inactive: categories.length - active,
      products,
    };
  }, [categories]);

  /* ------------------------------------------------------- filter and sort */

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return categories.filter((c) => {
      if (statusFilter !== "ALL" && c.status !== statusFilter) return false;
      if (!q) return true;
      return (
        c.name.toLowerCase().includes(q) ||
        c.slug.toLowerCase().includes(q) ||
        (c.description ?? "").toLowerCase().includes(q)
      );
    });
  }, [categories, search, statusFilter]);

  const sorted = useMemo(() => {
    const list = [...filtered];
    if (sortMode === "name") {
      list.sort((a, b) => a.name.localeCompare(b.name, "vi"));
    } else if (sortMode === "products") {
      list.sort(
        (a, b) =>
          b._count.products - a._count.products ||
          a.sortOrder - b.sortOrder ||
          a.name.localeCompare(b.name, "vi"),
      );
    } else {
      list.sort(
        (a, b) =>
          a.sortOrder - b.sortOrder || a.name.localeCompare(b.name, "vi"),
      );
    }
    return list;
  }, [filtered, sortMode]);

  /** Reordering only makes sense on the full, unfiltered rail. */
  const canReorder = sortMode === "custom" && statusFilter === "ALL" && !search;

  const totalPages = Math.max(1, Math.ceil(sorted.length / pageSize));
  // Filtering can shrink the list below the current page; clamp on read instead
  // of writing state back from an effect.
  const safePage = Math.min(page, totalPages);

  const paged = useMemo(() => {
    const start = (safePage - 1) * pageSize;
    return sorted.slice(start, start + pageSize);
  }, [sorted, safePage, pageSize]);

  const resetFiltersAndPage = () => setPage(1);

  /* ---------------------------------------------------------------- actions */

  const openCreate = () => {
    const nextSort =
      categories.reduce((max, c) => Math.max(max, c.sortOrder), 0) + 10;
    setEditing(null);
    setForm({ ...EMPTY_FORM, sortOrder: String(nextSort) });
    setDialogOpen(true);
  };

  const openEdit = (category: CategoryItem) => {
    setEditing(category);
    setForm({
      name: category.name,
      description: category.description ?? "",
      icon: category.icon ?? "",
      sortOrder: String(category.sortOrder),
      status: category.status === "INACTIVE" ? "INACTIVE" : "ACTIVE",
    });
    setDialogOpen(true);
  };

  const handleSave = async (event: React.FormEvent) => {
    event.preventDefault();
    const name = form.name.trim();
    if (!name) {
      toast.error("Tên thể loại không được để trống");
      return;
    }

    setSaving(true);
    try {
      const res = await fetch(
        editing
          ? `/api/admin/categories/${editing.id}`
          : "/api/admin/categories",
        {
          method: editing ? "PATCH" : "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            name,
            description: form.description.trim() || null,
            icon: form.icon.trim() || null,
            sortOrder: Number(form.sortOrder) || 0,
            ...(editing ? { status: form.status } : {}),
          }),
        },
      );
      const json = await res.json();
      if (!res.ok) throw new Error(json.message || "Lưu thể loại thất bại");

      toast.success(editing ? "Đã cập nhật thể loại" : "Đã tạo thể loại mới");
      setDialogOpen(false);
      setEditing(null);
      await fetchCategories({ silent: true });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Lưu thể loại thất bại");
    } finally {
      setSaving(false);
    }
  };

  const patchCategory = async (id: string, body: Record<string, unknown>) => {
    const res = await fetch(`/api/admin/categories/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const json = await res.json();
    if (!res.ok) throw new Error(json.message || "Cập nhật thể loại thất bại");
    return json;
  };

  const handleToggleStatus = async (category: CategoryItem) => {
    const nextStatus = category.status === "ACTIVE" ? "INACTIVE" : "ACTIVE";
    setActionId(`status-${category.id}`);
    // Optimistic: the rail is short and a failed PATCH is rolled back below.
    setCategories((prev) =>
      prev.map((c) =>
        c.id === category.id ? { ...c, status: nextStatus } : c,
      ),
    );
    try {
      await patchCategory(category.id, { status: nextStatus });
      toast.success(
        nextStatus === "ACTIVE"
          ? `Đã mở lại thể loại "${category.name}"`
          : `Đã tạm ngừng thể loại "${category.name}"`,
      );
    } catch (err) {
      setCategories((prev) =>
        prev.map((c) =>
          c.id === category.id ? { ...c, status: category.status } : c,
        ),
      );
      toast.error(
        err instanceof Error ? err.message : "Cập nhật trạng thái thất bại",
      );
    } finally {
      setActionId(null);
    }
  };

  const handleMove = async (category: CategoryItem, direction: -1 | 1) => {
    const all = [...categories].sort(
      (a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name, "vi"),
    );
    const index = all.findIndex((c) => c.id === category.id);
    const neighbour = all[index + direction];
    if (index < 0 || !neighbour) return;

    const currentOrder = category.sortOrder;
    const neighbourOrder = neighbour.sortOrder;
    // Equal sortOrder values would keep the pair glued together, so nudge the
    // moved row one slot past its neighbour in that case.
    const movedOrder =
      currentOrder === neighbourOrder
        ? neighbourOrder + direction
        : neighbourOrder;

    setActionId(`move-${category.id}`);
    try {
      await Promise.all([
        patchCategory(category.id, { sortOrder: movedOrder }),
        patchCategory(neighbour.id, { sortOrder: currentOrder }),
      ]);
      await fetchCategories({ silent: true });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Đổi thứ tự thất bại");
      await fetchCategories({ silent: true });
    } finally {
      setActionId(null);
    }
  };

  const handleDelete = async (category: CategoryItem) => {
    if (
      !confirm(
        `Xoá thể loại "${category.name}"? Thao tác này không thể hoàn tác.`,
      )
    )
      return;

    setActionId(`delete-${category.id}`);
    try {
      const res = await fetch(`/api/admin/categories/${category.id}`, {
        method: "DELETE",
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.message || "Xoá thể loại thất bại");

      toast.success(`Đã xoá thể loại "${category.name}"`);
      await fetchCategories({ silent: true });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Xoá thể loại thất bại");
    } finally {
      setActionId(null);
    }
  };

  /* -------------------------------------------------------------------- ui */

  return (
    <div className="space-y-6 max-w-6xl mx-auto">
      {/* Title */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-2xl font-black">Quản Lý Thể Loại</h1>
            {isRefreshing && (
              <Badge
                variant="outline"
                className="text-[10px] text-primary border-primary/30 animate-pulse"
              >
                Đang cập nhật...
              </Badge>
            )}
          </div>
          <p className="text-xs text-muted-foreground mt-1">
            Tạo, sắp xếp và bật/tắt thể loại sản phẩm. Thể loại tạm ngừng sẽ bị
            ẩn khỏi trang bán hàng nhưng sản phẩm bên trong vẫn được giữ nguyên.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={() => fetchCategories({ silent: true })}
            disabled={loading || isRefreshing}
            className="h-8 text-xs font-semibold gap-1.5"
          >
            <RefreshCw
              className={cn(
                "h-3.5 w-3.5",
                (loading || isRefreshing) && "animate-spin",
              )}
            />
            Làm mới
          </Button>
          <Button
            size="sm"
            onClick={openCreate}
            className="h-8 text-xs font-semibold gap-1.5"
          >
            <Plus className="h-3.5 w-3.5" /> Thêm thể loại
          </Button>
        </div>
      </div>

      {/* Summary Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="rounded-2xl border bg-card p-4 shadow-sm flex items-center justify-between">
          <div>
            <span className="text-xs text-muted-foreground block">
              Tổng thể loại
            </span>
            <span className="text-2xl font-black text-foreground">
              {metrics.total}
            </span>
          </div>
          <div className="h-10 w-10 rounded-xl bg-primary/10 text-primary flex items-center justify-center">
            <Tags className="h-5 w-5" />
          </div>
        </div>

        <div className="rounded-2xl border bg-card p-4 shadow-sm flex items-center justify-between">
          <div>
            <span className="text-xs text-muted-foreground block">
              Đang hoạt động
            </span>
            <span className="text-2xl font-black text-emerald-600">
              {metrics.active}
            </span>
          </div>
          <div className="h-10 w-10 rounded-xl bg-emerald-500/10 text-emerald-600 flex items-center justify-center">
            <CheckCircle2 className="h-5 w-5" />
          </div>
        </div>

        <div className="rounded-2xl border bg-card p-4 shadow-sm flex items-center justify-between">
          <div>
            <span className="text-xs text-muted-foreground block">
              Tạm ngừng
            </span>
            <span className="text-2xl font-black text-amber-600 dark:text-amber-400">
              {metrics.inactive}
            </span>
          </div>
          <div className="h-10 w-10 rounded-xl bg-amber-500/10 text-amber-600 flex items-center justify-center">
            <CirclePause className="h-5 w-5" />
          </div>
        </div>

        <div className="rounded-2xl border bg-card p-4 shadow-sm flex items-center justify-between">
          <div>
            <span className="text-xs text-muted-foreground block">
              Sản phẩm đã phân loại
            </span>
            <span className="text-2xl font-black text-sky-600 dark:text-sky-400">
              {metrics.products}
            </span>
          </div>
          <div className="h-10 w-10 rounded-xl bg-sky-500/10 text-sky-600 flex items-center justify-center">
            <Package className="h-5 w-5" />
          </div>
        </div>
      </div>

      {/* Filter & Search Bar */}
      <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3 bg-card p-3 rounded-2xl border">
        <form
          onSubmit={(event) => {
            event.preventDefault();
            resetFiltersAndPage();
          }}
          className="flex-1 relative"
        >
          <Search className="absolute left-3 top-2.5 h-4 w-4 text-muted-foreground" />
          <Input
            value={search}
            onChange={(event) => {
              setSearch(event.target.value);
              resetFiltersAndPage();
            }}
            placeholder="Tìm theo tên, slug hoặc mô tả thể loại..."
            className="pl-9 pr-8 h-9 text-xs"
          />
          {search && (
            <button
              type="button"
              onClick={() => {
                setSearch("");
                resetFiltersAndPage();
              }}
              aria-label="Xoá tìm kiếm"
              className="absolute right-2.5 top-2.5 text-muted-foreground hover:text-foreground"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </form>

        <div className="flex items-center gap-2 flex-wrap">
          <FilterCombobox
            icon={CheckCircle2}
            label="Lọc theo trạng thái"
            value={statusFilter}
            onChange={(val) => {
              setStatusFilter(val);
              resetFiltersAndPage();
            }}
            options={[
              { value: "ALL", label: "Mọi trạng thái" },
              { value: "ACTIVE", label: "Đang hoạt động" },
              { value: "INACTIVE", label: "Tạm ngừng" },
            ]}
            className="w-full sm:w-40"
          />

          <FilterCombobox
            icon={ArrowUpDown}
            label="Sắp xếp thể loại"
            value={sortMode}
            onChange={(val) => {
              setSortMode(val as SortMode);
              resetFiltersAndPage();
            }}
            options={[
              { value: "custom", label: "Thứ tự hiển thị" },
              { value: "name", label: "Tên A → Z" },
              { value: "products", label: "Nhiều sản phẩm nhất" },
            ]}
            neutralValues={["custom"]}
            className="w-full sm:w-44"
          />
        </div>
      </div>

      {/* Category Table */}
      <div className="rounded-2xl border bg-card shadow-sm overflow-hidden">
        {loading && categories.length === 0 ? (
          <div className="py-20 flex items-center justify-center">
            <Loader2 className="h-8 w-8 animate-spin text-primary" />
          </div>
        ) : sorted.length === 0 ? (
          <div className="py-16 text-center space-y-3">
            <FolderTree className="h-10 w-10 mx-auto text-muted-foreground/40" />
            <p className="text-xs text-muted-foreground">
              {categories.length === 0
                ? "Chưa có thể loại nào. Tạo thể loại đầu tiên để phân nhóm sản phẩm."
                : "Không có thể loại nào khớp với bộ lọc hiện tại."}
            </p>
            {categories.length === 0 && (
              <Button
                size="sm"
                onClick={openCreate}
                className="text-xs gap-1.5"
              >
                <Plus className="h-3.5 w-3.5" /> Thêm thể loại
              </Button>
            )}
          </div>
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead>
                  <tr className="border-b bg-muted/40 text-muted-foreground font-semibold">
                    <th className="py-3 px-3 w-24">Thứ tự</th>
                    <th className="py-3 px-4">Thể loại</th>
                    <th className="py-3 px-4">Mô tả</th>
                    <th className="py-3 px-4">Sản phẩm</th>
                    <th className="py-3 px-4">Trạng thái</th>
                    <th className="py-3 px-4">Cập nhật</th>
                    <th className="py-3 px-4 text-right">Thao tác</th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {paged.map((category) => {
                    const busy = actionId?.endsWith(category.id) ?? false;
                    const inUse =
                      category._count.products > 0 ||
                      category._count.supplierProducts > 0;
                    const rowIndex = sorted.findIndex(
                      (c) => c.id === category.id,
                    );

                    return (
                      <tr
                        key={category.id}
                        className={cn(
                          "hover:bg-muted/30 transition-colors",
                          busy && "opacity-60",
                        )}
                      >
                        <td className="py-2 px-3">
                          <div className="flex items-center gap-1">
                            <div className="flex flex-col">
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon-sm"
                                onClick={() => handleMove(category, -1)}
                                disabled={!canReorder || rowIndex <= 0 || busy}
                                title={
                                  canReorder
                                    ? "Đưa lên trước"
                                    : "Bỏ lọc và chọn sắp xếp theo thứ tự hiển thị để đổi chỗ"
                                }
                                aria-label="Đưa lên trước"
                                className="h-4 w-4 text-muted-foreground"
                              >
                                <ArrowUp className="h-3 w-3" />
                              </Button>
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon-sm"
                                onClick={() => handleMove(category, 1)}
                                disabled={
                                  !canReorder ||
                                  rowIndex >= sorted.length - 1 ||
                                  busy
                                }
                                title="Đưa xuống sau"
                                aria-label="Đưa xuống sau"
                                className="h-4 w-4 text-muted-foreground"
                              >
                                <ArrowDown className="h-3 w-3" />
                              </Button>
                            </div>
                            <span className="font-bold tabular-nums text-foreground">
                              {category.sortOrder}
                            </span>
                          </div>
                        </td>

                        <td className="py-3 px-4">
                          <div className="flex items-center gap-2">
                            <div className="h-8 w-8 shrink-0 rounded-lg bg-primary/10 text-primary flex items-center justify-center text-sm">
                              {category.icon || <Layers className="h-4 w-4" />}
                            </div>
                            <div className="min-w-0">
                              <div className="font-bold text-foreground truncate">
                                {category.name}
                              </div>
                              <div className="text-[10px] text-muted-foreground font-mono truncate">
                                /{category.slug}
                              </div>
                            </div>
                          </div>
                        </td>

                        <td className="py-3 px-4 max-w-[280px]">
                          <p className="text-[11px] text-muted-foreground line-clamp-2">
                            {category.description || "—"}
                          </p>
                        </td>

                        <td className="py-3 px-4">
                          <Link
                            href={`/admin/products?categoryId=${category.id}`}
                            className="inline-flex items-center gap-1 font-black text-primary hover:underline"
                            title="Xem sản phẩm thuộc thể loại này"
                          >
                            <Package className="h-3.5 w-3.5" />
                            {category._count.products}
                          </Link>
                          {category._count.supplierProducts > 0 && (
                            <div className="text-[10px] text-muted-foreground mt-0.5">
                              {category._count.supplierProducts} SKU NCC
                            </div>
                          )}
                        </td>

                        <td className="py-3 px-4">
                          <Badge
                            variant="outline"
                            className={cn(
                              "text-[10px]",
                              category.status === "ACTIVE"
                                ? "bg-emerald-500/10 text-emerald-600 border-emerald-500/20"
                                : "bg-amber-500/10 text-amber-600 border-amber-500/20",
                            )}
                          >
                            {category.status === "ACTIVE"
                              ? "Hoạt động"
                              : "Tạm ngừng"}
                          </Badge>
                        </td>

                        <td className="py-3 px-4 text-[11px] text-muted-foreground whitespace-nowrap">
                          {formatDateTime(category.updatedAt)}
                        </td>

                        <td className="py-3 px-4">
                          <div className="flex items-center justify-end gap-1">
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon-sm"
                              onClick={() => openEdit(category)}
                              disabled={busy}
                              title="Sửa thể loại"
                              aria-label={`Sửa ${category.name}`}
                              className="text-muted-foreground hover:text-primary"
                            >
                              <Pencil className="h-3.5 w-3.5" />
                            </Button>

                            <Button
                              type="button"
                              variant="ghost"
                              size="icon-sm"
                              onClick={() => handleToggleStatus(category)}
                              disabled={busy}
                              title={
                                category.status === "ACTIVE"
                                  ? "Tạm ngừng thể loại"
                                  : "Mở lại thể loại"
                              }
                              aria-label={`Đổi trạng thái ${category.name}`}
                              className={cn(
                                "text-muted-foreground",
                                category.status === "ACTIVE"
                                  ? "hover:text-amber-600"
                                  : "hover:text-emerald-600",
                              )}
                            >
                              {category.status === "ACTIVE" ? (
                                <CirclePause className="h-3.5 w-3.5" />
                              ) : (
                                <CheckCircle2 className="h-3.5 w-3.5" />
                              )}
                            </Button>

                            <Button
                              type="button"
                              variant="ghost"
                              size="icon-sm"
                              onClick={() => handleDelete(category)}
                              disabled={busy || inUse}
                              title={
                                inUse
                                  ? "Thể loại còn sản phẩm — hãy chuyển sang tạm ngừng thay vì xoá"
                                  : "Xoá thể loại"
                              }
                              aria-label={`Xoá ${category.name}`}
                              className="text-muted-foreground hover:text-destructive"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </Button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <AdminPagination
              page={safePage}
              totalPages={totalPages}
              total={sorted.length}
              pageSize={pageSize}
              onPageChange={setPage}
              onPageSizeChange={(size) => {
                setPageSize(size);
                setPage(1);
              }}
              itemLabel="thể loại"
              loading={isRefreshing}
            />
          </>
        )}
      </div>

      {/* Create / edit dialog */}
      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent className="sm:max-w-lg">
          <form onSubmit={handleSave} className="space-y-4">
            <DialogHeader>
              <DialogTitle className="text-base font-black">
                {editing ? "Sửa thể loại" : "Thêm thể loại mới"}
              </DialogTitle>
              <DialogDescription className="text-xs">
                {editing
                  ? "Thay đổi tên sẽ cập nhật slug và toàn bộ danh mục đang hiển thị."
                  : "Thể loại mới được tạo ở trạng thái hoạt động."}
              </DialogDescription>
            </DialogHeader>

            <div className="space-y-3">
              <div className="space-y-1.5">
                <Label htmlFor="category-name" className="text-xs font-bold">
                  Tên thể loại <span className="text-destructive">*</span>
                </Label>
                <Input
                  id="category-name"
                  value={form.name}
                  onChange={(event) =>
                    setForm((prev) => ({ ...prev, name: event.target.value }))
                  }
                  placeholder="Ví dụ: Tài khoản Netflix"
                  className="h-9 text-xs"
                  autoFocus
                />
                {!editing && form.name.trim() && (
                  <p className="text-[10px] text-muted-foreground font-mono">
                    /{slugify(form.name.trim())}
                  </p>
                )}
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <Label htmlFor="category-icon" className="text-xs font-bold">
                    Biểu tượng
                  </Label>
                  <Input
                    id="category-icon"
                    value={form.icon}
                    onChange={(event) =>
                      setForm((prev) => ({
                        ...prev,
                        icon: event.target.value.slice(0, 8),
                      }))
                    }
                    placeholder="🎬"
                    className="h-9 text-xs"
                  />
                  <p className="text-[10px] text-muted-foreground">
                    Emoji hoặc ký tự ngắn.
                  </p>
                </div>

                <div className="space-y-1.5">
                  <Label
                    htmlFor="category-sort-order"
                    className="text-xs font-bold"
                  >
                    Thứ tự hiển thị
                  </Label>
                  <Input
                    id="category-sort-order"
                    type="number"
                    inputMode="numeric"
                    value={form.sortOrder}
                    onChange={(event) =>
                      setForm((prev) => ({
                        ...prev,
                        sortOrder: event.target.value,
                      }))
                    }
                    className="h-9 text-xs"
                  />
                  <p className="text-[10px] text-muted-foreground">
                    Số nhỏ hiển thị trước.
                  </p>
                </div>
              </div>

              {editing && (
                <div className="space-y-1.5">
                  <Label
                    htmlFor="category-status"
                    className="text-xs font-bold"
                  >
                    Trạng thái
                  </Label>
                  <select
                    id="category-status"
                    value={form.status}
                    onChange={(event) =>
                      setForm((prev) => ({
                        ...prev,
                        status: event.target.value as "ACTIVE" | "INACTIVE",
                      }))
                    }
                    className="h-9 w-full px-3 rounded-lg border bg-background text-xs font-semibold"
                  >
                    <option value="ACTIVE">Hoạt động</option>
                    <option value="INACTIVE">Tạm ngừng</option>
                  </select>
                </div>
              )}

              <div className="space-y-1.5">
                <Label
                  htmlFor="category-description"
                  className="text-xs font-bold"
                >
                  Mô tả
                </Label>
                <Textarea
                  id="category-description"
                  value={form.description}
                  onChange={(event) =>
                    setForm((prev) => ({
                      ...prev,
                      description: event.target.value,
                    }))
                  }
                  placeholder="Mô tả ngắn hiển thị trên trang thể loại."
                  className="min-h-20 text-xs"
                  maxLength={500}
                />
                <p className="text-[10px] text-muted-foreground text-right">
                  {form.description.length}/500
                </p>
              </div>
            </div>

            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setDialogOpen(false)}
                disabled={saving}
                className="text-xs"
              >
                Huỷ
              </Button>
              <Button
                type="submit"
                size="sm"
                disabled={saving}
                className="text-xs gap-1.5"
              >
                {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                {editing ? "Lưu thay đổi" : "Tạo thể loại"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
