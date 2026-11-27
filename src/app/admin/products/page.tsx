"use client";

import {
  Suspense,
  useEffect,
  useState,
  useRef,
  useCallback,
  useTransition,
} from "react";
import { useSearchParams } from "next/navigation";
import {
  Package,
  Search,
  Plus,
  RefreshCw,
  Loader2,
  DollarSign,
  TrendingUp,
  Layers,
  CheckCircle2,
  AlertTriangle,
  Edit3,
  Trash2,
  Eye,
  EyeOff,
  Star,
  Truck,
  ChevronDown,
  SlidersHorizontal,
  X,
  type LucideIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
  DialogDescription,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { toast } from "sonner";
import Link from "next/link";
import { cn } from "@/lib/utils";
import { AdminPagination } from "@/components/admin/admin-pagination";
import {
  DEFAULT_PRODUCT_IMAGE,
  getProductImageUrl,
} from "@/lib/utils/product-image";
import {
  ImportStockDialog,
  type CategoryOption,
} from "../stock/import-stock-dialog";

interface ProductItem {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  image: string | null;
  category: { id: string; name: string; slug: string } | null;
  categoryId: string | null;
  supplierCost: string;
  sellingPrice: string;
  profitType: "PERCENTAGE" | "FIXED";
  profitValue: string;
  pricingMode: "AUTO" | "MANUAL";
  profitAmount: string;
  profitRatePercent: string;
  stock: number | null;
  status: "ACTIVE" | "INACTIVE" | "OUT_OF_STOCK" | "DISCONTINUED";
  isFeatured: boolean;
  isHidden: boolean;
  sortOrder: number;
  lastSyncedAt: string | null;
  createdAt: string;
  activeSupplier: {
    id: string;
    name: string;
    adapterKey: string;
    supplierProductId: string;
    supplierCost: string;
  } | null;
  mappingsCount: number;
}

/**
 * Native <select> dressed up with a leading icon: keeps keyboard/mobile
 * behaviour of the platform control while matching the toolbar height.
 */
function FilterSelect({
  icon: Icon,
  label,
  value,
  onChange,
  className,
  children,
}: {
  icon: LucideIcon;
  label: string;
  value: string;
  onChange: (value: string) => void;
  className?: string;
  children: React.ReactNode;
}) {
  const isActive = value !== "ALL" && value !== "";

  return (
    <div className={cn("relative min-w-0", className)}>
      <Icon
        className={cn(
          "pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2",
          isActive ? "text-primary" : "text-muted-foreground",
        )}
      />
      <select
        value={value}
        aria-label={label}
        onChange={(event) => onChange(event.target.value)}
        className={cn(
          "h-8 w-full cursor-pointer appearance-none truncate rounded-lg border bg-background pl-8 pr-7 text-[11px] font-semibold transition-colors hover:border-primary/40 focus:border-primary focus:outline-none",
          isActive
            ? "border-primary/40 bg-primary/5 text-primary"
            : "text-foreground",
        )}
      >
        {children}
      </select>
      <ChevronDown className="pointer-events-none absolute right-2 top-1/2 h-3 w-3 -translate-y-1/2 text-muted-foreground" />
    </div>
  );
}

function AdminProductsPageContent() {
  // `?categoryId=` comes from the category manager so "x sản phẩm" lands on the
  // filtered list. Reading it here (inside Suspense) keeps SSR and hydration in
  // sync instead of setting state from an effect after mount.
  const searchParams = useSearchParams();

  const [products, setProducts] = useState<ProductItem[]>([]);
  const [categories, setCategories] = useState<any[]>([]);
  const [suppliers, setSuppliers] = useState<any[]>([]);
  const [metrics, setMetrics] = useState({
    total: 0,
    activeCount: 0,
    outOfStockCount: 0,
    autoPricingCount: 0,
  });

  const [loading, setLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [actionLoading, setActionLoading] = useState<string | null>(null);

  // Filters
  const [searchTerm, setSearchTerm] = useState("");
  const [selectedCategory, setSelectedCategory] = useState(
    searchParams.get("categoryId") ?? "",
  );
  const [selectedSupplier, setSelectedSupplier] = useState("ALL");
  const [selectedStatus, setSelectedStatus] = useState("ALL");
  const [selectedPricingMode, setSelectedPricingMode] = useState("ALL");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [totalPages, setTotalPages] = useState(1);
  const [total, setTotal] = useState(0);

  // Ref to always track latest active filters so realtime updates and async callbacks never lose filter context
  const filtersRef = useRef({
    page: 1,
    pageSize: 25,
    searchTerm: "",
    selectedCategory: "",
    selectedSupplier: "ALL",
    selectedStatus: "ALL",
    selectedPricingMode: "ALL",
  });

  useEffect(() => {
    filtersRef.current = {
      page,
      pageSize,
      searchTerm,
      selectedCategory,
      selectedSupplier,
      selectedStatus,
      selectedPricingMode,
    };
  }, [
    page,
    pageSize,
    searchTerm,
    selectedCategory,
    selectedSupplier,
    selectedStatus,
    selectedPricingMode,
  ]);

  // Modal: Edit Price & Profit
  const [pricingModalProduct, setPricingModalProduct] =
    useState<ProductItem | null>(null);
  const [editPricingMode, setEditPricingMode] = useState<"AUTO" | "MANUAL">(
    "AUTO",
  );
  const [editProfitType, setEditProfitType] = useState<"PERCENTAGE" | "FIXED">(
    "PERCENTAGE",
  );
  const [editProfitValue, setEditProfitValue] = useState("10");
  const [editManualSellingPrice, setEditManualSellingPrice] = useState("");

  // Modal: edit an existing product's details
  const [editModalProduct, setEditModalProduct] =
    useState<Partial<ProductItem> | null>(null);

  // Creating a product goes through the warehouse wizard, which creates the
  // SKU and imports its first accounts in a single flow.
  const [stockImportOpen, setStockImportOpen] = useState(false);

  // Selection state
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [bulkPricingModalOpen, setBulkPricingModalOpen] = useState(false);
  const [bulkProfitType, setBulkProfitType] = useState<"PERCENTAGE" | "FIXED">(
    "PERCENTAGE",
  );
  const [bulkProfitValue, setBulkProfitValue] = useState("15");
  const [bulkPricingMode, setBulkPricingMode] = useState<"AUTO" | "MANUAL">(
    "AUTO",
  );
  const [bulkManualPrice, setBulkManualPrice] = useState("");

  const isAllSelected =
    products.length > 0 && products.every((p) => selectedIds.includes(p.id));
  const isSomeSelected =
    products.some((p) => selectedIds.includes(p.id)) && !isAllSelected;

  const handleToggleSelectAll = () => {
    if (isAllSelected) {
      setSelectedIds((prev) =>
        prev.filter((id) => !products.some((p) => p.id === id)),
      );
    } else {
      setSelectedIds((prev) => [
        ...new Set([...prev, ...products.map((p) => p.id)]),
      ]);
    }
  };

  const handleToggleSelectOne = (id: string) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
    );
  };

  const handleClearSelection = () => {
    setSelectedIds([]);
  };

  const fetchProducts = useCallback(
    async (options?: {
      silent?: boolean;
      filters?: Partial<typeof filtersRef.current>;
    }) => {
      const silent = options?.silent ?? false;
      const activeFilters = {
        ...filtersRef.current,
        ...(options?.filters || {}),
      };

      if (!silent) {
        setLoading(true);
      } else {
        setIsRefreshing(true);
      }

      try {
        const params = new URLSearchParams({
          page: activeFilters.page.toString(),
          limit: activeFilters.pageSize.toString(),
          search: activeFilters.searchTerm,
          categoryId: activeFilters.selectedCategory,
          supplierId: activeFilters.selectedSupplier,
          status: activeFilters.selectedStatus,
          pricingMode: activeFilters.selectedPricingMode,
        });

        const res = await fetch(`/api/admin/products?${params.toString()}`);
        const json = await res.json();
        if (res.ok) {
          setProducts(json.data.products || []);
          setMetrics(
            json.data.metrics || {
              total: 0,
              activeCount: 0,
              outOfStockCount: 0,
              autoPricingCount: 0,
            },
          );
          setTotalPages(json.data.pagination?.totalPages || 1);
          setTotal(json.data.pagination?.total || 0);
          if (json.data.filterOptions) {
            setCategories(json.data.filterOptions.categories || []);
            setSuppliers(json.data.filterOptions.suppliers || []);
          }
        }
      } catch {
        // Ignored
      } finally {
        if (!silent) {
          setLoading(false);
        }
        setIsRefreshing(false);
      }
    },
    [],
  );

  // Initial load
  useEffect(() => {
    fetchProducts();
  }, [fetchProducts]);

  // Realtime SSE listener for automatic catalog updates without losing filters and without flickering table
  useEffect(() => {
    const source = new EventSource("/api/realtime");
    source.onmessage = (event) => {
      try {
        const data = JSON.parse(event.data);
        if (data.type === "product.synced" || data.type === "product.updated") {
          // Silent fetch preserves active filters and does NOT trigger full table unmount/flicker
          fetchProducts({ silent: true });
          toast.info("Đã tự động cập nhật danh mục sản phẩm thời gian thực!", {
            id: "realtime-product-sync",
            duration: 2500,
          });
        }
      } catch {}
    };
    return () => source.close();
  }, [fetchProducts]);

  const handleSearch = (e: React.FormEvent) => {
    e.preventDefault();
    setPage(1);
    fetchProducts({ filters: { page: 1, searchTerm } });
  };

  const hasActiveFilters =
    Boolean(searchTerm) ||
    Boolean(selectedCategory) ||
    selectedSupplier !== "ALL" ||
    selectedStatus !== "ALL" ||
    selectedPricingMode !== "ALL";

  const handleClearFilters = () => {
    setSearchTerm("");
    setSelectedCategory("");
    setSelectedSupplier("ALL");
    setSelectedStatus("ALL");
    setSelectedPricingMode("ALL");
    setPage(1);
    fetchProducts({
      filters: {
        page: 1,
        searchTerm: "",
        selectedCategory: "",
        selectedSupplier: "ALL",
        selectedStatus: "ALL",
        selectedPricingMode: "ALL",
      },
    });
  };

  const handleExecuteBulkAction = async (action: string, data?: any) => {
    if (selectedIds.length === 0) return;
    setActionLoading(`bulk-${action}`);
    try {
      const res = await fetch("/api/admin/products/bulk", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ids: selectedIds,
          action,
          data,
        }),
      });
      const json = await res.json();
      if (!res.ok)
        throw new Error(
          json.message || json.error?.message || "Thao tác hàng loạt thất bại",
        );
      toast.success(json.message || "Thao tác thành công!");
      if (action === "DELETE") {
        setSelectedIds([]);
      }
      fetchProducts({ silent: true });
    } catch (err: any) {
      toast.error(err.message);
    } finally {
      setActionLoading(null);
    }
  };

  // Quick Sync Single Product SKU
  const handleSyncProduct = async (product: ProductItem) => {
    setActionLoading(`sync-${product.id}`);
    try {
      const res = await fetch(`/api/admin/products/${product.id}/sync`, {
        method: "POST",
      });
      const json = await res.json();
      if (!res.ok)
        throw new Error(
          json.message || json.error?.message || "Đồng bộ SKU thất bại",
        );
      toast.success(
        json.message || "Đã đồng bộ SKU từ nhà cung cấp thành công!",
      );
      fetchProducts({ silent: true });
    } catch (err: any) {
      toast.error(err.message);
    } finally {
      setActionLoading(null);
    }
  };

  // Toggle Active Status with in-place optimistic update
  const handleToggleStatus = async (product: ProductItem) => {
    const nextStatus = product.status === "ACTIVE" ? "INACTIVE" : "ACTIVE";
    setActionLoading(`toggle-${product.id}`);
    setProducts((prev) =>
      prev.map((p) => (p.id === product.id ? { ...p, status: nextStatus } : p)),
    );
    try {
      const res = await fetch(`/api/admin/products/${product.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: nextStatus }),
      });
      const json = await res.json();
      if (!res.ok)
        throw new Error(
          json.message || json.error?.message || "Cập nhật trạng thái thất bại",
        );
      toast.success(
        `Đã chuyển trạng thái sang ${nextStatus === "ACTIVE" ? "ĐANG BÁN" : "TẠM NGỪNG"}`,
      );
      fetchProducts({ silent: true });
    } catch (err: any) {
      toast.error(err.message);
      // Rollback
      setProducts((prev) =>
        prev.map((p) =>
          p.id === product.id ? { ...p, status: product.status } : p,
        ),
      );
    } finally {
      setActionLoading(null);
    }
  };

  // Toggle Hidden with in-place optimistic update
  const handleToggleHidden = async (product: ProductItem) => {
    const nextHidden = !product.isHidden;
    setActionLoading(`hidden-${product.id}`);
    setProducts((prev) =>
      prev.map((p) =>
        p.id === product.id ? { ...p, isHidden: nextHidden } : p,
      ),
    );
    try {
      const res = await fetch(`/api/admin/products/${product.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ isHidden: nextHidden }),
      });
      const json = await res.json();
      if (!res.ok)
        throw new Error(
          json.message || json.error?.message || "Cập nhật hiển thị thất bại",
        );
      toast.success(
        nextHidden
          ? "Đã ẩn sản phẩm khỏi trang chủ"
          : "Đã hiện sản phẩm trên trang chủ",
      );
      fetchProducts({ silent: true });
    } catch (err: any) {
      toast.error(err.message);
      setProducts((prev) =>
        prev.map((p) =>
          p.id === product.id ? { ...p, isHidden: product.isHidden } : p,
        ),
      );
    } finally {
      setActionLoading(null);
    }
  };

  // Open Quick Pricing Dialog
  const openPricingModal = (product: ProductItem) => {
    setPricingModalProduct(product);
    setEditPricingMode(product.pricingMode);
    setEditProfitType(product.profitType);
    setEditProfitValue(product.profitValue);
    setEditManualSellingPrice(product.sellingPrice);
  };

  // Save Quick Pricing Changes
  const handleSavePricing = async () => {
    if (!pricingModalProduct) return;
    setActionLoading("save-pricing");
    try {
      const body: any = {
        pricingMode: editPricingMode,
        profitType: editProfitType,
        profitValue: Number(editProfitValue) || 10,
      };
      if (editPricingMode === "MANUAL") {
        body.sellingPrice = Number(editManualSellingPrice) || 0;
      }

      const res = await fetch(`/api/admin/products/${pricingModalProduct.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const json = await res.json();
      if (!res.ok)
        throw new Error(
          json.message || json.error?.message || "Cập nhật giá bán thất bại",
        );
      toast.success(
        "Đã cập nhật giá bán & công thức biên lợi nhuận thành công!",
      );
      setPricingModalProduct(null);
      fetchProducts({ silent: true });
    } catch (err: any) {
      toast.error(err.message);
    } finally {
      setActionLoading(null);
    }
  };

  // Save edited product details
  const handleSaveFullProduct = async () => {
    if (!editModalProduct) return;
    setActionLoading("save-full");
    try {
      const res = await fetch(`/api/admin/products/${editModalProduct.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(editModalProduct),
      });
      const json = await res.json();
      if (!res.ok)
        throw new Error(
          json.message || json.error?.message || "Lưu sản phẩm thất bại",
        );

      setEditModalProduct(null);
      toast.success("Đã cập nhật chi tiết sản phẩm!");
      fetchProducts({ silent: true });
    } catch (err: any) {
      toast.error(err.message);
    } finally {
      setActionLoading(null);
    }
  };

  // Delete Product
  const handleDeleteProduct = async (product: ProductItem) => {
    if (!confirm(`Bạn có chắc chắn muốn xóa sản phẩm "${product.name}"?`))
      return;
    setActionLoading(`delete-${product.id}`);
    try {
      const res = await fetch(`/api/admin/products/${product.id}`, {
        method: "DELETE",
      });
      const json = await res.json();
      if (!res.ok)
        throw new Error(
          json.message || json.error?.message || "Xóa sản phẩm thất bại",
        );
      toast.success(json.message || "Đã xóa sản phẩm thành công!");
      fetchProducts({ silent: true });
    } catch (err: any) {
      toast.error(err.message);
    } finally {
      setActionLoading(null);
    }
  };

  // Helper calculation preview for AUTO pricing modal
  const costNum = pricingModalProduct
    ? Number(pricingModalProduct.supplierCost)
    : 0;
  let simulatedSelling = costNum;
  if (editPricingMode === "AUTO") {
    const val = Number(editProfitValue) || 0;
    if (editProfitType === "PERCENTAGE") {
      simulatedSelling = Math.round(costNum * (1 + val / 100));
    } else {
      simulatedSelling = costNum + val;
    }
  } else {
    simulatedSelling = Number(editManualSellingPrice) || 0;
  }
  const simulatedProfit = simulatedSelling - costNum;

  return (
    <div className="space-y-6 max-w-7xl mx-auto">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2.5">
            <h1 className="text-2xl font-black">Quản Lý Sản Phẩm & Giá Bán</h1>
            {isRefreshing && (
              <Badge
                variant="outline"
                className="text-[10px] text-primary border-primary/30 bg-primary/5 animate-pulse gap-1 py-0.5 px-2"
              >
                <RefreshCw className="h-3 w-3 animate-spin" /> Đang cập nhật
                live...
              </Badge>
            )}
          </div>
          <p className="text-xs text-muted-foreground mt-1">
            Theo dõi danh mục sản phẩm số, cấu hình biên lợi nhuận tự động và
            liên kết nguồn hàng từ nhà cung cấp.
          </p>
        </div>

        <div className="flex items-center gap-2.5">
          <Link href="/admin/sync">
            <Button
              variant="outline"
              size="sm"
              className="font-bold text-xs gap-1.5 shadow-xs"
            >
              <RefreshCw className="h-3.5 w-3.5" /> Trung tâm đồng bộ NCC
            </Button>
          </Link>
          <Button
            size="sm"
            onClick={() => setStockImportOpen(true)}
            className="font-bold text-xs gap-1.5 shadow-sm"
          >
            <Plus className="h-4 w-4" /> Thêm sản phẩm mới
          </Button>
        </div>
      </div>

      {/* Metrics Row */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="rounded-2xl border bg-card p-4 shadow-xs space-y-1">
          <div className="flex items-center justify-between text-muted-foreground text-xs font-semibold">
            <span>Tổng sản phẩm</span>
            <Package className="h-4 w-4 text-primary" />
          </div>
          <div className="text-2xl font-black">{metrics.total}</div>
          <p className="text-[11px] text-muted-foreground">
            Tất cả sản phẩm trong catalogue
          </p>
        </div>

        <div className="rounded-2xl border bg-card p-4 shadow-xs space-y-1">
          <div className="flex items-center justify-between text-muted-foreground text-xs font-semibold">
            <span>Đang mở bán</span>
            <CheckCircle2 className="h-4 w-4 text-emerald-600" />
          </div>
          <div className="text-2xl font-black text-emerald-600">
            {metrics.activeCount}
          </div>
          <p className="text-[11px] text-muted-foreground">
            Sản phẩm khách hàng có thể mua
          </p>
        </div>

        <div className="rounded-2xl border bg-card p-4 shadow-xs space-y-1">
          <div className="flex items-center justify-between text-muted-foreground text-xs font-semibold">
            <span>Hết hàng / Tồn 0</span>
            <AlertTriangle className="h-4 w-4 text-amber-500" />
          </div>
          <div className="text-2xl font-black text-amber-500">
            {metrics.outOfStockCount}
          </div>
          <p className="text-[11px] text-muted-foreground">
            Cần NCC bổ sung kho tài khoản
          </p>
        </div>

        <div className="rounded-2xl border bg-card p-4 shadow-xs space-y-1">
          <div className="flex items-center justify-between text-muted-foreground text-xs font-semibold">
            <span>Tự động tính giá (AUTO)</span>
            <TrendingUp className="h-4 w-4 text-primary" />
          </div>
          <div className="text-2xl font-black text-primary">
            {metrics.autoPricingCount}
          </div>
          <p className="text-[11px] text-muted-foreground">
            Tự cập nhật theo biến động giá NCC
          </p>
        </div>
      </div>

      {/* Filter and Search Bar */}
      <div className="rounded-2xl border bg-card p-3 shadow-xs">
        <form onSubmit={handleSearch} className="space-y-2.5">
          {/* Row 1: keyword search + submit */}
          <div className="flex flex-col items-stretch gap-2 sm:flex-row sm:items-center">
            <div className="relative flex-1">
              <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                type="text"
                placeholder="Tìm theo tên sản phẩm, slug hoặc mã SKU nhà cung cấp..."
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                className="h-9 pl-9 pr-8 text-xs"
              />
              {searchTerm && (
                <button
                  type="button"
                  onClick={() => {
                    setSearchTerm("");
                    setPage(1);
                    fetchProducts({ filters: { page: 1, searchTerm: "" } });
                  }}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 cursor-pointer text-muted-foreground hover:text-foreground"
                  title="Xóa tìm kiếm"
                >
                  <X className="h-4 w-4" />
                </button>
              )}
            </div>

            <Button
              type="submit"
              size="sm"
              className="h-9 w-full shrink-0 cursor-pointer px-4 text-xs font-bold sm:w-auto"
            >
              <Search className="h-3.5 w-3.5" />
              Tìm kiếm
            </Button>
          </div>

          {/* Row 2: field filters */}
          <div className="flex flex-wrap items-center gap-2 border-t pt-2.5">
            <span className="flex items-center gap-1.5 pr-0.5 text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
              <SlidersHorizontal className="h-3.5 w-3.5" /> Lọc
            </span>

            <FilterSelect
              icon={Layers}
              label="Lọc theo danh mục"
              value={selectedCategory}
              onChange={(val) => {
                setSelectedCategory(val);
                setPage(1);
                fetchProducts({ filters: { page: 1, selectedCategory: val } });
              }}
              className="w-full sm:w-48"
            >
              <option value="">Tất cả danh mục</option>
              {categories.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </FilterSelect>

            <FilterSelect
              icon={Truck}
              label="Lọc theo nhà cung cấp"
              value={selectedSupplier}
              onChange={(val) => {
                setSelectedSupplier(val);
                setPage(1);
                fetchProducts({ filters: { page: 1, selectedSupplier: val } });
              }}
              className="w-full sm:w-56"
            >
              <option value="ALL">Tất cả nhà cung cấp</option>
              {suppliers.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name} ({s.adapterKey})
                </option>
              ))}
            </FilterSelect>

            <FilterSelect
              icon={CheckCircle2}
              label="Lọc theo trạng thái"
              value={selectedStatus}
              onChange={(val) => {
                setSelectedStatus(val);
                setPage(1);
                fetchProducts({ filters: { page: 1, selectedStatus: val } });
              }}
              className="w-full sm:w-44"
            >
              <option value="ALL">Tất cả trạng thái</option>
              <option value="ACTIVE">Đang mở bán</option>
              <option value="INACTIVE">Tạm ngưng</option>
              <option value="OUT_OF_STOCK">Hết hàng</option>
            </FilterSelect>

            <FilterSelect
              icon={DollarSign}
              label="Lọc theo cơ chế giá"
              value={selectedPricingMode}
              onChange={(val) => {
                setSelectedPricingMode(val);
                setPage(1);
                fetchProducts({
                  filters: { page: 1, selectedPricingMode: val },
                });
              }}
              className="w-full sm:w-44"
            >
              <option value="ALL">Mọi cơ chế giá</option>
              <option value="AUTO">Giá tự động</option>
              <option value="MANUAL">Ghim thủ công</option>
            </FilterSelect>

            {hasActiveFilters && (
              <button
                type="button"
                onClick={handleClearFilters}
                className="flex h-8 cursor-pointer items-center gap-1 rounded-lg px-2 text-[11px] font-semibold text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                title="Bỏ toàn bộ điều kiện lọc"
              >
                <X className="h-3.5 w-3.5" /> Xóa lọc
              </button>
            )}
          </div>
        </form>
      </div>

      {/* Bulk Action Toolbar */}
      {selectedIds.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3 p-3.5 rounded-2xl border border-primary/30 bg-primary/5 text-foreground shadow-xs animate-in fade-in slide-in-from-top-1 duration-150">
          <div className="flex items-center gap-3">
            <Badge variant="default" className="text-xs font-bold px-2.5 py-1">
              Đã chọn {selectedIds.length} sản phẩm
            </Badge>
            <button
              onClick={handleClearSelection}
              className="text-xs text-muted-foreground hover:text-foreground underline flex items-center gap-1 cursor-pointer font-medium"
            >
              <X className="h-3.5 w-3.5" /> Bỏ chọn
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              disabled={!!actionLoading}
              onClick={() =>
                handleExecuteBulkAction("UPDATE_STATUS", { status: "ACTIVE" })
              }
              className="h-8 text-xs font-semibold gap-1 text-emerald-600 hover:text-emerald-700 bg-background"
            >
              <CheckCircle2 className="h-3.5 w-3.5" /> Mở bán hàng loạt
            </Button>

            <Button
              variant="outline"
              size="sm"
              disabled={!!actionLoading}
              onClick={() =>
                handleExecuteBulkAction("UPDATE_STATUS", { status: "INACTIVE" })
              }
              className="h-8 text-xs font-semibold gap-1 text-amber-600 hover:text-amber-700 bg-background"
            >
              <AlertTriangle className="h-3.5 w-3.5" /> Tạm dừng
            </Button>

            <Button
              variant="outline"
              size="sm"
              disabled={!!actionLoading}
              onClick={() => setBulkPricingModalOpen(true)}
              className="h-8 text-xs font-semibold gap-1 text-primary hover:text-primary bg-background"
            >
              <DollarSign className="h-3.5 w-3.5" /> Đổi giá / % Lời
            </Button>

            <Button
              variant="outline"
              size="sm"
              disabled={!!actionLoading}
              onClick={() => handleExecuteBulkAction("SYNC")}
              className="h-8 text-xs font-semibold gap-1 text-blue-600 hover:text-blue-700 bg-background"
            >
              {actionLoading === "bulk-SYNC" ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <RefreshCw className="h-3.5 w-3.5" />
              )}
              Đồng bộ NCC
            </Button>

            <Button
              variant="outline"
              size="sm"
              disabled={!!actionLoading}
              onClick={() =>
                handleExecuteBulkAction("UPDATE_VISIBILITY", {
                  isHidden: false,
                })
              }
              className="h-8 text-xs font-semibold gap-1 bg-background"
              title="Hiện trên trang bán hàng"
            >
              <Eye className="h-3.5 w-3.5" /> Hiện
            </Button>

            <Button
              variant="outline"
              size="sm"
              disabled={!!actionLoading}
              onClick={() =>
                handleExecuteBulkAction("UPDATE_VISIBILITY", { isHidden: true })
              }
              className="h-8 text-xs font-semibold gap-1 bg-background"
              title="Ẩn khỏi trang bán hàng"
            >
              <EyeOff className="h-3.5 w-3.5" /> Ẩn
            </Button>

            <Button
              variant="destructive"
              size="sm"
              disabled={!!actionLoading}
              onClick={() => {
                if (
                  confirm(
                    `Bạn có chắc chắn muốn xóa ${selectedIds.length} sản phẩm đã chọn không? Hành động này không thể hoàn tác!`,
                  )
                ) {
                  handleExecuteBulkAction("DELETE");
                }
              }}
              className="h-8 text-xs font-semibold gap-1"
            >
              <Trash2 className="h-3.5 w-3.5" /> Xóa
            </Button>
          </div>
        </div>
      )}

      {/* Products Table */}
      <div className="overflow-hidden rounded-2xl border bg-card shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b bg-muted/30 px-4 py-2.5">
          <div className="flex items-center gap-2">
            <span className="text-xs font-bold text-foreground">
              Danh sách sản phẩm
            </span>
            <Badge
              variant="outline"
              className="h-5 rounded-md px-1.5 font-mono text-[10px]"
            >
              {products.length}/{metrics.total}
            </Badge>
            {loading && (
              <Loader2 className="h-3.5 w-3.5 animate-spin text-primary" />
            )}
          </div>
          <p className="text-[11px] text-muted-foreground">
            {isRefreshing
              ? "Đang cập nhật trực tiếp…"
              : "Bấm vào trạng thái để bật / tắt bán"}
          </p>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full min-w-[980px] table-fixed text-left text-xs">
            <colgroup>
              <col className="w-10" />
              <col />
              <col className="w-[130px]" />
              <col className="w-[96px]" />
              <col className="w-[130px]" />
              <col className="w-[80px]" />
              <col className="w-[110px]" />
              <col className="w-[152px]" />
            </colgroup>
            <thead>
              <tr className="border-b bg-muted/40 text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
                <th className="px-3 py-2.5 text-center">
                  <input
                    type="checkbox"
                    checked={isAllSelected}
                    ref={(el) => {
                      if (el) el.indeterminate = isSomeSelected;
                    }}
                    onChange={handleToggleSelectAll}
                    className="h-4 w-4 cursor-pointer rounded border-muted-foreground/30 text-primary focus:ring-1 focus:ring-primary"
                    title={
                      isAllSelected
                        ? "Bỏ chọn tất cả trang này"
                        : "Chọn tất cả trang này"
                    }
                  />
                </th>
                <th className="px-3 py-2.5">Sản phẩm</th>
                <th className="px-3 py-2.5">Nguồn NCC</th>
                <th className="px-3 py-2.5 text-right">Giá vốn</th>
                <th className="px-3 py-2.5 text-right">Giá bán / Lời</th>
                <th className="px-3 py-2.5 text-center">Tồn kho</th>
                <th className="px-3 py-2.5 text-center">Trạng thái</th>
                <th className="px-3 py-2.5 text-right">Thao tác</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {loading && products.length === 0 ? (
                <tr>
                  <td
                    colSpan={8}
                    className="py-16 text-center text-muted-foreground"
                  >
                    <Loader2 className="h-6 w-6 animate-spin mx-auto text-primary mb-2" />
                    Đang tải danh sách sản phẩm...
                  </td>
                </tr>
              ) : products.length === 0 ? (
                <tr>
                  <td
                    colSpan={8}
                    className="py-16 text-center text-muted-foreground"
                  >
                    Không tìm thấy sản phẩm nào phù hợp với bộ lọc.
                  </td>
                </tr>
              ) : (
                products.map((p) => {
                  const isAuto = p.pricingMode === "AUTO";
                  const hasSupplier = Boolean(p.activeSupplier);
                  const isSelected = selectedIds.includes(p.id);

                  return (
                    <tr
                      key={p.id}
                      className={cn(
                        "transition-colors",
                        isSelected ? "bg-primary/5" : "hover:bg-muted/40",
                      )}
                    >
                      {/* Selection Checkbox */}
                      <td className="px-3 py-3 text-center align-middle">
                        <input
                          type="checkbox"
                          checked={isSelected}
                          onChange={() => handleToggleSelectOne(p.id)}
                          className="h-4 w-4 cursor-pointer rounded border-muted-foreground/30 text-primary focus:ring-1 focus:ring-primary"
                        />
                      </td>

                      {/* Product Column */}
                      <td className="px-3 py-3">
                        <div className="flex items-center gap-3">
                          <div className="h-10 w-10 shrink-0 overflow-hidden rounded-lg border bg-muted/60">
                            <img
                              src={getProductImageUrl(p.image)}
                              alt={p.name}
                              onError={(e) => {
                                e.currentTarget.src = DEFAULT_PRODUCT_IMAGE;
                              }}
                              className="h-full w-full object-cover"
                            />
                          </div>

                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5">
                              <span
                                className="truncate text-[13px] font-bold text-foreground"
                                title={p.name}
                              >
                                {p.name}
                              </span>
                              {p.isFeatured && (
                                <span
                                  className="shrink-0"
                                  title="Sản phẩm đang ghim"
                                >
                                  <Star
                                    className="h-3 w-3 fill-amber-500 text-amber-500"
                                    aria-label="Sản phẩm đang ghim"
                                  />
                                </span>
                              )}
                              {p.isHidden && (
                                <span
                                  className="shrink-0"
                                  title="Đang ẩn khỏi trang bán"
                                >
                                  <EyeOff
                                    className="h-3 w-3 text-amber-500"
                                    aria-label="Đang ẩn khỏi trang bán"
                                  />
                                </span>
                              )}
                            </div>

                            <div className="mt-1 flex min-w-0 items-center gap-1.5">
                              {p.category && (
                                <span
                                  className="max-w-[55%] truncate rounded-md bg-muted px-1.5 py-0.5 text-[10px] font-semibold text-muted-foreground"
                                  title={p.category.name}
                                >
                                  {p.category.name}
                                </span>
                              )}
                              <span
                                className="truncate font-mono text-[10px] text-muted-foreground/70"
                                title={`/${p.slug}`}
                              >
                                /{p.slug}
                              </span>
                            </div>
                          </div>
                        </div>
                      </td>

                      {/* Supplier Column */}
                      <td className="px-3 py-3">
                        {p.activeSupplier ? (
                          <div className="min-w-0">
                            <span
                              className="block truncate font-semibold text-primary"
                              title={p.activeSupplier.name}
                            >
                              {p.activeSupplier.name}
                            </span>
                            <span className="mt-0.5 flex min-w-0 items-center gap-1 text-[10px] text-muted-foreground">
                              <span className="shrink-0">SKU</span>
                              <code
                                className="truncate rounded bg-muted px-1 font-mono font-bold"
                                title={p.activeSupplier.supplierProductId}
                              >
                                {p.activeSupplier.supplierProductId}
                              </code>
                            </span>
                          </div>
                        ) : (
                          <span className="text-[11px] italic text-muted-foreground">
                            Tự quản lý kho
                          </span>
                        )}
                      </td>

                      {/* Cost Column */}
                      <td className="whitespace-nowrap px-3 py-3 text-right align-middle">
                        <span className="font-mono font-semibold tabular-nums text-muted-foreground">
                          {Number(p.supplierCost).toLocaleString("vi-VN")} đ
                        </span>
                      </td>

                      {/* Price & Profit Margin Column */}
                      <td className="whitespace-nowrap px-3 py-3 text-right align-middle">
                        <div className="flex items-center justify-end gap-1">
                          <span className="font-mono text-[13px] font-black tabular-nums text-foreground">
                            {Number(p.sellingPrice).toLocaleString("vi-VN")} đ
                          </span>
                          <span
                            className={cn(
                              "rounded px-1 text-[9px] font-bold",
                              isAuto
                                ? "bg-primary/10 text-primary"
                                : "bg-muted text-muted-foreground",
                            )}
                            title={
                              isAuto
                                ? "Giá tự động theo nhà cung cấp"
                                : "Giá ghim thủ công"
                            }
                          >
                            {isAuto ? "AUTO" : "MANUAL"}
                          </span>
                        </div>
                        <div className="mt-0.5 whitespace-nowrap text-[10px] font-semibold text-emerald-600">
                          +{Number(p.profitAmount).toLocaleString("vi-VN")} đ
                          <span className="ml-1 font-normal text-muted-foreground">
                            ({p.profitRatePercent}%)
                          </span>
                        </div>
                      </td>

                      {/* Stock Column */}
                      <td className="px-3 py-3 text-center align-middle">
                        {p.stock === null ? (
                          <span className="text-[10px] font-semibold text-emerald-600">
                            Không giới hạn
                          </span>
                        ) : p.stock <= 0 ? (
                          <Badge variant="destructive" className="text-[10px]">
                            Hết hàng
                          </Badge>
                        ) : (
                          <span className="font-mono text-xs font-bold tabular-nums text-foreground">
                            {p.stock.toLocaleString("vi-VN")}
                          </span>
                        )}
                      </td>

                      {/* Status Column */}
                      <td className="px-3 py-3 text-center align-middle">
                        <button
                          type="button"
                          onClick={() => handleToggleStatus(p)}
                          disabled={actionLoading === `toggle-${p.id}`}
                          className={cn(
                            "inline-flex cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-full border px-2 py-0.5 text-[10px] font-bold transition-colors disabled:opacity-60",
                            p.status === "ACTIVE"
                              ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 hover:bg-emerald-500/20 dark:text-emerald-400"
                              : "border-amber-500/30 bg-amber-500/10 text-amber-700 hover:bg-amber-500/20 dark:text-amber-400",
                          )}
                          title="Click để bật/tắt bán"
                        >
                          <span
                            className={cn(
                              "h-1.5 w-1.5 rounded-full",
                              p.status === "ACTIVE"
                                ? "bg-emerald-500"
                                : "bg-amber-500",
                            )}
                          />
                          {p.status === "ACTIVE" ? "Đang bán" : "Tạm dừng"}
                        </button>
                      </td>

                      {/* Actions Column */}
                      <td className="px-3 py-3 text-right align-middle">
                        <div className="flex items-center justify-end gap-0.5">
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => openPricingModal(p)}
                            className="h-7 w-7 p-0 text-muted-foreground hover:text-primary"
                            title="Sửa công thức giá & biên lợi nhuận"
                          >
                            <DollarSign className="h-3.5 w-3.5" />
                          </Button>

                          {hasSupplier && (
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => handleSyncProduct(p)}
                              disabled={actionLoading === `sync-${p.id}`}
                              className="h-7 w-7 p-0 text-muted-foreground hover:text-primary"
                              title="Đồng bộ SKU từ nhà cung cấp"
                            >
                              {actionLoading === `sync-${p.id}` ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              ) : (
                                <RefreshCw className="h-3.5 w-3.5" />
                              )}
                            </Button>
                          )}

                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => setEditModalProduct({ ...p })}
                            className="h-7 w-7 p-0 text-muted-foreground hover:text-foreground"
                            title="Chỉnh sửa thông tin chi tiết"
                          >
                            <Edit3 className="h-3.5 w-3.5" />
                          </Button>

                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => handleToggleHidden(p)}
                            disabled={actionLoading === `hidden-${p.id}`}
                            className="h-7 w-7 p-0 text-muted-foreground hover:text-foreground"
                            title={
                              p.isHidden
                                ? "Hiện trên trang chủ"
                                : "Ẩn khỏi trang chủ"
                            }
                          >
                            {p.isHidden ? (
                              <EyeOff className="h-3.5 w-3.5 text-amber-500" />
                            ) : (
                              <Eye className="h-3.5 w-3.5" />
                            )}
                          </Button>

                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => handleDeleteProduct(p)}
                            disabled={actionLoading === `delete-${p.id}`}
                            className="h-7 w-7 p-0 text-muted-foreground hover:text-destructive"
                            title="Xóa sản phẩm"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </Button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {/* Table footer / pagination */}
        <AdminPagination
          page={page}
          totalPages={totalPages}
          total={total}
          pageSize={pageSize}
          pageSizeOptions={[10, 25, 50, 100]}
          loading={loading || isRefreshing}
          itemLabel="sản phẩm"
          onPageChange={(next) => {
            setPage(next);
            fetchProducts({ filters: { page: next } });
          }}
          onPageSizeChange={(size) => {
            setPageSize(size);
            setPage(1);
            fetchProducts({ filters: { page: 1, pageSize: size } });
          }}
        />
      </div>

      {/* Modal 1: Quick Pricing & Profit Formula */}
      {pricingModalProduct && (
        <Dialog open={true} onOpenChange={() => setPricingModalProduct(null)}>
          <DialogContent className="sm:max-w-md">
            <DialogHeader>
              <DialogTitle className="text-base font-bold flex items-center gap-2">
                <DollarSign className="h-5 w-5 text-primary" />
                Cài Đặt Giá & Biên Lợi Nhuận
              </DialogTitle>
              <DialogDescription className="text-xs truncate max-w-sm">
                Sản phẩm:{" "}
                <span className="font-bold text-foreground">
                  {pricingModalProduct.name}
                </span>
              </DialogDescription>
            </DialogHeader>

            <div className="space-y-4 py-2 text-xs">
              {/* Cost Highlight */}
              <div className="rounded-xl border bg-muted/40 p-3 flex items-center justify-between">
                <div>
                  <span className="text-[11px] text-muted-foreground block font-medium">
                    Giá vốn hiện tại từ NCC
                  </span>
                  <span className="text-base font-mono font-black text-foreground">
                    {costNum.toLocaleString("vi-VN")} đ
                  </span>
                </div>
                {pricingModalProduct.activeSupplier && (
                  <Badge variant="outline" className="text-[10px]">
                    NCC: {pricingModalProduct.activeSupplier.name}
                  </Badge>
                )}
              </div>

              {/* Pricing Mode Radio */}
              <div className="space-y-1.5">
                <label className="font-semibold text-muted-foreground">
                  Cơ chế định giá
                </label>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setEditPricingMode("AUTO")}
                    className={`rounded-xl border p-2.5 text-left transition-all ${
                      editPricingMode === "AUTO"
                        ? "border-primary bg-primary/5 text-primary ring-1 ring-primary"
                        : "hover:bg-muted text-muted-foreground"
                    }`}
                  >
                    <span className="font-bold block text-xs">
                      Tự động (AUTO)
                    </span>
                    <span className="text-[10px] block opacity-80 mt-0.5">
                      Tự tính giá theo vốn NCC + Lời
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setEditPricingMode("MANUAL")}
                    className={`rounded-xl border p-2.5 text-left transition-all ${
                      editPricingMode === "MANUAL"
                        ? "border-primary bg-primary/5 text-primary ring-1 ring-primary"
                        : "hover:bg-muted text-muted-foreground"
                    }`}
                  >
                    <span className="font-bold block text-xs">
                      Ghim thủ công (MANUAL)
                    </span>
                    <span className="text-[10px] block opacity-80 mt-0.5">
                      Đặt một mức giá cố định duy nhất
                    </span>
                  </button>
                </div>
              </div>

              {editPricingMode === "AUTO" ? (
                <div className="space-y-3 pt-1 border-t">
                  <div className="grid grid-cols-2 gap-3">
                    <div className="space-y-1.5">
                      <label className="font-semibold text-muted-foreground">
                        Loại lợi nhuận
                      </label>
                      <select
                        value={editProfitType}
                        onChange={(e) =>
                          setEditProfitType(e.target.value as any)
                        }
                        className="w-full h-9 rounded-lg border bg-background px-3 text-xs font-semibold"
                      >
                        <option value="PERCENTAGE">Phần trăm (%)</option>
                        <option value="FIXED">Cố định (VNĐ)</option>
                      </select>
                    </div>

                    <div className="space-y-1.5">
                      <label className="font-semibold text-muted-foreground">
                        Giá trị lời (
                        {editProfitType === "PERCENTAGE" ? "%" : "VNĐ"})
                      </label>
                      <Input
                        type="number"
                        value={editProfitValue}
                        onChange={(e) => setEditProfitValue(e.target.value)}
                        className="h-9 font-bold text-xs"
                      />
                    </div>
                  </div>
                </div>
              ) : (
                <div className="space-y-1.5 pt-1 border-t">
                  <label className="font-semibold text-muted-foreground">
                    Giá bán niêm yết (VNĐ) *
                  </label>
                  <Input
                    type="number"
                    value={editManualSellingPrice}
                    onChange={(e) => setEditManualSellingPrice(e.target.value)}
                    className="h-9 font-mono font-bold text-sm"
                    placeholder="Nhập giá bán..."
                  />
                </div>
              )}

              {/* Simulation Result Box */}
              <div className="rounded-xl border border-primary/20 bg-primary/5 p-3 space-y-1.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="text-muted-foreground font-medium">
                    Giá bán khách hàng sẽ thấy:
                  </span>
                  <span className="font-mono font-black text-base text-primary">
                    {simulatedSelling.toLocaleString("vi-VN")} đ
                  </span>
                </div>
                <div className="flex items-center justify-between text-[11px] text-emerald-600 font-semibold border-t border-primary/10 pt-1.5">
                  <span>Tiền lời mỗi đơn hàng:</span>
                  <span>+{simulatedProfit.toLocaleString("vi-VN")} đ</span>
                </div>
              </div>
            </div>

            <DialogFooter>
              <Button
                variant="outline"
                onClick={() => setPricingModalProduct(null)}
              >
                Hủy
              </Button>
              <Button
                onClick={handleSavePricing}
                disabled={actionLoading === "save-pricing"}
              >
                {actionLoading === "save-pricing" && (
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                )}
                Lưu cài đặt giá
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}

      {/* Modal 2: Edit Full Product */}
      {editModalProduct && (
        <Dialog open={true} onOpenChange={() => setEditModalProduct(null)}>
          <DialogContent className="sm:max-w-lg max-h-[90vh] overflow-y-auto">
            <DialogHeader>
              <DialogTitle className="text-base font-bold flex items-center gap-2">
                <Package className="h-5 w-5 text-primary" />
                Chỉnh Sửa Chi Tiết Sản Phẩm
              </DialogTitle>
              <DialogDescription className="text-xs">
                Cập nhật thông tin hiển thị, danh mục và cấu hình bán hàng cho
                SKU này.
              </DialogDescription>
            </DialogHeader>

            <div className="space-y-4 py-2 text-xs">
              <div className="space-y-1.5">
                <label className="font-semibold text-muted-foreground">
                  Tên sản phẩm *
                </label>
                <Input
                  type="text"
                  required
                  value={editModalProduct.name || ""}
                  onChange={(e) =>
                    setEditModalProduct({
                      ...editModalProduct,
                      name: e.target.value,
                    })
                  }
                  placeholder="Ví dụ: Tài khoản Netflix 1 tháng Premium 4K"
                  className="h-9 text-xs font-semibold"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <label className="font-semibold text-muted-foreground">
                    Danh mục
                  </label>
                  <select
                    value={editModalProduct.categoryId || ""}
                    onChange={(e) =>
                      setEditModalProduct({
                        ...editModalProduct,
                        categoryId: e.target.value || null,
                      })
                    }
                    className="w-full h-9 rounded-lg border bg-background px-3 text-xs font-semibold"
                  >
                    <option value="">Không phân loại</option>
                    {categories.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="space-y-1.5">
                  <label className="font-semibold text-muted-foreground">
                    Tồn kho (để trống nếu vô hạn)
                  </label>
                  <Input
                    type="number"
                    value={
                      editModalProduct.stock !== undefined &&
                      editModalProduct.stock !== null
                        ? editModalProduct.stock
                        : ""
                    }
                    onChange={(e) =>
                      setEditModalProduct({
                        ...editModalProduct,
                        stock:
                          e.target.value !== "" ? Number(e.target.value) : null,
                      })
                    }
                    placeholder="Vô hạn / Theo NCC"
                    className="h-9 text-xs font-mono"
                  />
                </div>
              </div>

              <div className="space-y-1.5">
                <label className="font-semibold text-muted-foreground">
                  URL Hình ảnh
                </label>
                <Input
                  type="text"
                  value={editModalProduct.image || ""}
                  onChange={(e) =>
                    setEditModalProduct({
                      ...editModalProduct,
                      image: e.target.value,
                    })
                  }
                  placeholder="https://..."
                  className="h-9 text-xs font-mono"
                />
              </div>

              <div className="space-y-1.5">
                <label className="font-semibold text-muted-foreground">
                  Mô tả sản phẩm
                </label>
                <textarea
                  rows={3}
                  value={editModalProduct.description || ""}
                  onChange={(e) =>
                    setEditModalProduct({
                      ...editModalProduct,
                      description: e.target.value,
                    })
                  }
                  placeholder="Thông tin chi tiết gói tài khoản, hướng dẫn kích hoạt..."
                  className="w-full rounded-lg border bg-background p-2.5 text-xs focus:ring-1 focus:ring-primary focus:outline-none"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <label className="font-semibold text-muted-foreground">
                    Giá vốn (VNĐ)
                  </label>
                  <Input
                    type="number"
                    value={editModalProduct.supplierCost || "0"}
                    onChange={(e) =>
                      setEditModalProduct({
                        ...editModalProduct,
                        supplierCost: e.target.value,
                      })
                    }
                    className="h-9 text-xs font-mono font-bold"
                  />
                </div>

                <div className="space-y-1.5">
                  <label className="font-semibold text-muted-foreground">
                    Giá bán niêm yết (VNĐ)
                  </label>
                  <Input
                    type="number"
                    value={editModalProduct.sellingPrice || "0"}
                    onChange={(e) =>
                      setEditModalProduct({
                        ...editModalProduct,
                        sellingPrice: e.target.value,
                      })
                    }
                    className="h-9 text-xs font-mono font-bold text-primary"
                  />
                </div>
              </div>

              <div className="flex items-center gap-4 pt-2 border-t">
                <label className="flex items-center gap-2 cursor-pointer text-xs font-semibold">
                  <input
                    type="checkbox"
                    checked={editModalProduct.isFeatured || false}
                    onChange={(e) =>
                      setEditModalProduct({
                        ...editModalProduct,
                        isFeatured: e.target.checked,
                      })
                    }
                    className="rounded border-muted-foreground/30 text-primary h-4 w-4"
                  />
                  Ghim nổi bật trên trang chủ
                </label>

                <label className="flex items-center gap-2 cursor-pointer text-xs font-semibold">
                  <input
                    type="checkbox"
                    checked={editModalProduct.isHidden || false}
                    onChange={(e) =>
                      setEditModalProduct({
                        ...editModalProduct,
                        isHidden: e.target.checked,
                      })
                    }
                    className="rounded border-muted-foreground/30 text-primary h-4 w-4"
                  />
                  Ẩn sản phẩm khỏi danh mục
                </label>
              </div>
            </div>

            <DialogFooter>
              <Button
                variant="outline"
                onClick={() => setEditModalProduct(null)}
              >
                Hủy
              </Button>
              <Button
                onClick={handleSaveFullProduct}
                disabled={actionLoading === "save-full"}
              >
                {actionLoading === "save-full" && (
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                )}
                Lưu thay đổi
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}

      {/* Modal: Bulk Pricing & Profit Margin */}
      <Dialog
        open={bulkPricingModalOpen}
        onOpenChange={setBulkPricingModalOpen}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="text-lg font-black flex items-center gap-2">
              <DollarSign className="h-5 w-5 text-primary" />
              Cập nhật giá hàng loạt ({selectedIds.length} sản phẩm)
            </DialogTitle>
            <DialogDescription className="text-xs">
              Thiết lập công thức tính giá bán hoặc biên lợi nhuận cho toàn bộ{" "}
              {selectedIds.length} sản phẩm đang được chọn.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4 py-2 text-xs">
            {/* Mode selection */}
            <div className="space-y-1.5">
              <label className="font-semibold text-muted-foreground">
                Cơ chế định giá
              </label>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setBulkPricingMode("AUTO")}
                  className={`p-2.5 rounded-xl border text-left cursor-pointer transition-all ${
                    bulkPricingMode === "AUTO"
                      ? "border-primary bg-primary/5 font-bold text-primary"
                      : "border-border hover:bg-muted font-medium text-muted-foreground"
                  }`}
                >
                  <div className="font-bold">Tự động (AUTO)</div>
                  <div className="text-[11px] opacity-80 mt-0.5">
                    Giá vốn NCC + Biên lợi nhuận
                  </div>
                </button>
                <button
                  type="button"
                  onClick={() => setBulkPricingMode("MANUAL")}
                  className={`p-2.5 rounded-xl border text-left cursor-pointer transition-all ${
                    bulkPricingMode === "MANUAL"
                      ? "border-primary bg-primary/5 font-bold text-primary"
                      : "border-border hover:bg-muted font-medium text-muted-foreground"
                  }`}
                >
                  <div className="font-bold">Ghim cố định (MANUAL)</div>
                  <div className="text-[11px] opacity-80 mt-0.5">
                    Đặt một mức giá bán cố định
                  </div>
                </button>
              </div>
            </div>

            {bulkPricingMode === "AUTO" ? (
              <div className="space-y-3 p-3 rounded-xl bg-muted/40 border">
                <div className="space-y-1.5">
                  <label className="font-semibold text-muted-foreground">
                    Cách tính biên lợi nhuận
                  </label>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => setBulkProfitType("PERCENTAGE")}
                      className={`p-2 rounded-lg border text-center font-semibold cursor-pointer ${
                        bulkProfitType === "PERCENTAGE"
                          ? "border-primary bg-primary text-primary-foreground font-bold"
                          : "border-border bg-background"
                      }`}
                    >
                      Phần trăm (%)
                    </button>
                    <button
                      type="button"
                      onClick={() => setBulkProfitType("FIXED")}
                      className={`p-2 rounded-lg border text-center font-semibold cursor-pointer ${
                        bulkProfitType === "FIXED"
                          ? "border-primary bg-primary text-primary-foreground font-bold"
                          : "border-border bg-background"
                      }`}
                    >
                      Số tiền cố định (VNĐ)
                    </button>
                  </div>
                </div>

                <div className="space-y-1.5">
                  <label className="font-semibold text-muted-foreground">
                    {bulkProfitType === "PERCENTAGE"
                      ? "Tỷ lệ lời (%) cộng thêm vào giá vốn"
                      : "Số tiền lời (VNĐ) cộng thêm"}
                  </label>
                  <Input
                    type="number"
                    min="0"
                    step={bulkProfitType === "PERCENTAGE" ? "1" : "1000"}
                    value={bulkProfitValue}
                    onChange={(e) => setBulkProfitValue(e.target.value)}
                    placeholder={
                      bulkProfitType === "PERCENTAGE"
                        ? "Ví dụ: 15"
                        : "Ví dụ: 5000"
                    }
                    className="h-9 text-xs font-mono font-bold"
                  />
                  <p className="text-[11px] text-muted-foreground">
                    {bulkProfitType === "PERCENTAGE"
                      ? "Ví dụ: Vốn NCC 10.000đ + 15% lời => Giá bán 11.500đ"
                      : "Ví dụ: Vốn NCC 10.000đ + 5.000đ lời => Giá bán 15.000đ"}
                  </p>
                </div>
              </div>
            ) : (
              <div className="space-y-1.5 p-3 rounded-xl bg-muted/40 border">
                <label className="font-semibold text-muted-foreground">
                  Giá bán niêm yết mới (VNĐ)
                </label>
                <Input
                  type="number"
                  min="0"
                  step="1000"
                  value={bulkManualPrice}
                  onChange={(e) => setBulkManualPrice(e.target.value)}
                  placeholder="Ví dụ: 25000"
                  className="h-9 text-xs font-mono font-bold"
                />
                <p className="text-[11px] text-muted-foreground">
                  Tất cả {selectedIds.length} sản phẩm sẽ được gán giá bán này
                  bất kể giá vốn NCC.
                </p>
              </div>
            )}
          </div>

          <DialogFooter>
            <Button
              variant="outline"
              size="sm"
              onClick={() => setBulkPricingModalOpen(false)}
            >
              Hủy
            </Button>
            <Button
              size="sm"
              disabled={actionLoading === "bulk-UPDATE_PRICING"}
              onClick={async () => {
                await handleExecuteBulkAction("UPDATE_PRICING", {
                  pricingMode: bulkPricingMode,
                  profitType: bulkProfitType,
                  profitValue: Number(bulkProfitValue) || 10,
                  sellingPrice:
                    bulkPricingMode === "MANUAL"
                      ? Number(bulkManualPrice) || 0
                      : undefined,
                });
                setBulkPricingModalOpen(false);
              }}
            >
              {actionLoading === "bulk-UPDATE_PRICING" && (
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              )}
              Áp dụng cho {selectedIds.length} sản phẩm
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Modal 3: Create a product through the warehouse wizard */}
      <ImportStockDialog
        open={stockImportOpen}
        onOpenChange={(next) => {
          setStockImportOpen(next);
          // The wizard can create a category/product mid-flow, so pull a fresh
          // list whenever it closes — even if the file step was skipped.
          if (!next) fetchProducts({ silent: true });
        }}
        categories={categories as CategoryOption[]}
        onCategoryCreated={(category) => {
          setCategories((current) => [...current, category]);
          fetchProducts({ silent: true });
        }}
        onImported={(result, product) => {
          if (result.imported > 0) {
            toast.success(
              `Đã nhập ${result.imported.toLocaleString("vi-VN")} tài khoản cho "${product.name}"`,
            );
          }
          fetchProducts({ silent: true });
        }}
      />
    </div>
  );
}

/**
 * `useSearchParams` needs a Suspense boundary so the route can still be
 * prerendered; the shell shows the same spinner the table uses while loading.
 */
export default function AdminProductsPage() {
  return (
    <Suspense
      fallback={
        <div className="py-20 flex items-center justify-center">
          <Loader2 className="h-8 w-8 animate-spin text-primary" />
        </div>
      }
    >
      <AdminProductsPageContent />
    </Suspense>
  );
}
