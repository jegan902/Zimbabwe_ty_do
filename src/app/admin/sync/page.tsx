"use client";

import { useEffect, useState, useRef, useCallback } from "react";
import {
  RefreshCw,
  Play,
  CheckCircle2,
  XCircle,
  Clock,
  AlertTriangle,
  Loader2,
  Layers,
  Settings,
  Zap,
  ArrowRight,
  TrendingUp,
  Eye,
  Lock,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { AdminPagination } from "@/components/admin/admin-pagination";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { toast } from "sonner";
import Link from "next/link";

/** Human-readable gap between "now" and the next scheduled run. */
function formatCountdown(
  target: string,
  now: number,
): { label: string; overdue: boolean } {
  const diffMs = new Date(target).getTime() - now;
  if (Number.isNaN(diffMs)) return { label: "", overdue: false };

  if (diffMs <= 0) {
    const lateSeconds = Math.floor(-diffMs / 1000);
    return {
      label:
        lateSeconds < 60
          ? `đang tới lượt (trễ ${lateSeconds}s)`
          : `đang tới lượt (trễ ${Math.floor(lateSeconds / 60)} phút)`,
      overdue: true,
    };
  }

  const seconds = Math.round(diffMs / 1000);
  if (seconds < 60) return { label: `còn ${seconds} giây`, overdue: false };

  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) {
    const rest = seconds % 60;
    return {
      label: `còn ${minutes} phút${rest ? ` ${rest} giây` : ""}`,
      overdue: false,
    };
  }

  return {
    label: `còn ${Math.floor(minutes / 60)} giờ ${minutes % 60} phút`,
    overdue: false,
  };
}

/**
 * Owns its own 1-second timer so only this label re-renders — the table below
 * must not re-render every tick.
 */
function NextRunCountdown({ target }: { target: string }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, []);

  const { label, overdue } = formatCountdown(target, now);
  return (
    <span
      className={`font-semibold ${overdue ? "text-amber-600" : "text-muted-foreground"}`}
    >
      ({label})
    </span>
  );
}

/** Flat list of SKUs a run touched, with the before/after note recorded server-side. */
function SyncItemList({ items, empty }: { items: any[]; empty: string }) {
  if (items.length === 0) {
    return (
      <p className="px-3 py-6 text-center text-[11px] text-muted-foreground">
        {empty}
      </p>
    );
  }

  return (
    <div className="max-h-64 divide-y overflow-y-auto rounded-xl border">
      {items.map((item) => (
        <div key={item.id} className="px-3 py-2 space-y-0.5">
          <div className="flex items-center justify-between gap-2">
            <span className="max-w-[340px] truncate font-semibold text-foreground">
              {item.name}
            </span>
            <span className="shrink-0 font-mono text-[10px] text-muted-foreground">
              #{item.supplierProductId || "-"}
            </span>
          </div>
          {item.detail && (
            <p className="text-[10px] text-muted-foreground break-words">
              {item.detail}
            </p>
          )}
        </div>
      ))}
    </div>
  );
}

export default function AdminSyncPage() {
  const [suppliers, setSuppliers] = useState<any[]>([]);
  const [logs, setLogs] = useState<any[]>([]);
  const [logsTotal, setLogsTotal] = useState(0);
  const [logPage, setLogPage] = useState(1);
  const [logPageSize, setLogPageSize] = useState(20);
  const [selectedSupplierId, setSelectedSupplierId] = useState<string>("");
  const [loading, setLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [syncingAll, setSyncingAll] = useState(false);

  // Sync settings for selected supplier
  const [syncSettings, setSyncSettings] = useState<{
    syncInterval: number;
    isAutoSyncEnabled: boolean;
    nextSyncAt: string | null;
    autoSyncPaused?: boolean;
    autoSyncSupported?: boolean;
  } | null>(null);
  const [savingSettings, setSavingSettings] = useState(false);

  // Detail dialog for a single sync run
  const [detailLogId, setDetailLogId] = useState<string | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailData, setDetailData] = useState<{
    log: any;
    items: any[];
    priceChanges: any[];
    priceChangesTruncated?: boolean;
  } | null>(null);

  const selectedSupplierIdRef = useRef(selectedSupplierId);
  useEffect(() => {
    selectedSupplierIdRef.current = selectedSupplierId;
  }, [selectedSupplierId]);

  // Page + page size live in refs so the 20s poll and the SSE refresh keep the
  // admin on the page they are reading instead of snapping back to page 1.
  const logPageRef = useRef(1);
  const logPageSizeRef = useRef(20);
  const logsRequestRef = useRef(0);

  const loadLogsAndSettings = useCallback(
    async (supplierId: string, page?: number) => {
      const targetPage = page ?? logPageRef.current;
      const requestId = ++logsRequestRef.current;
      try {
        const [logsRes, settingsRes] = await Promise.all([
          fetch(
            `/api/admin/suppliers/${supplierId}/sync-logs?page=${targetPage}&limit=${logPageSizeRef.current}`,
          ),
          fetch(`/api/admin/suppliers/${supplierId}/sync-settings`),
        ]);
        const logsJson = await logsRes.json();
        const settingsJson = await settingsRes.json();

        // A newer request already landed — drop this payload (fast page clicks).
        if (requestId !== logsRequestRef.current) return;

        if (logsRes.ok) {
          const payload = logsJson.data;
          const items = Array.isArray(payload) ? payload : payload?.items || [];
          setLogs(items);
          setLogsTotal(
            Array.isArray(payload)
              ? items.length
              : (payload?.pagination?.total ?? items.length),
          );
        }
        if (settingsRes.ok) setSyncSettings(settingsJson.data);
      } catch {
        // Ignored
      }
    },
    [],
  );

  const fetchSuppliersAndLogs = useCallback(
    async (options?: { silent?: boolean }) => {
      if (!options?.silent) {
        setLoading(true);
      } else {
        setIsRefreshing(true);
      }
      try {
        const res = await fetch("/api/admin/suppliers");
        const json = await res.json();
        const list = Array.isArray(json.data)
          ? json.data
          : json.data?.suppliers || [];
        if (res.ok && list.length > 0) {
          setSuppliers(list);
          const currentId = selectedSupplierIdRef.current;
          const activeId =
            currentId && list.some((s: any) => s.id === currentId)
              ? currentId
              : list[0].id;
          setSelectedSupplierId(activeId);
          loadLogsAndSettings(activeId);
        }
      } catch {
        // Ignored
      } finally {
        setLoading(false);
        setIsRefreshing(false);
      }
    },
    [loadLogsAndSettings],
  );

  useEffect(() => {
    fetchSuppliersAndLogs();
  }, [fetchSuppliersAndLogs]);

  // Realtime SSE listener for sync status, logs and supplier balance
  useEffect(() => {
    const source = new EventSource("/api/realtime");
    source.onmessage = (event) => {
      try {
        const data = JSON.parse(event.data);
        if (
          data.type === "sync.status" ||
          data.type === "product.synced" ||
          data.type === "supplier.balance"
        ) {
          fetchSuppliersAndLogs({ silent: true });
          toast.info("Đã tự động cập nhật số dư & lịch sử đồng bộ NCC!", {
            id: "realtime-sync-status",
            duration: 3000,
          });
        }
      } catch {}
    };
    return () => source.close();
  }, [fetchSuppliersAndLogs]);

  // The worker writes a new `nextSyncAt` and a new log row when a scheduled run
  // finishes. Nothing pushes that to the browser, so poll while the tab is open
  // — otherwise the time and the table stay frozen until a manual reload.
  useEffect(() => {
    const timer = setInterval(() => {
      if (document.visibilityState !== "visible") return;
      const supplierId = selectedSupplierIdRef.current;
      if (supplierId) loadLogsAndSettings(supplierId);
    }, 20_000);
    return () => clearInterval(timer);
  }, [loadLogsAndSettings]);

  // Sync Selected Supplier
  const handleSyncSelected = async () => {
    if (!selectedSupplierId) return;
    setSyncing(true);
    try {
      const res = await fetch(
        `/api/admin/suppliers/${selectedSupplierId}/sync`,
        {
          method: "POST",
        },
      );
      const json = await res.json();
      if (!res.ok)
        throw new Error(
          json.message || json.error?.message || "Đồng bộ thất bại",
        );
      toast.success(
        `Đồng bộ hoàn tất: ${json.data.newProducts} mới, ${json.data.updatedProducts} cập nhật, ${json.data.priceChangedProducts} đổi giá`,
      );
      loadLogsAndSettings(selectedSupplierId);
    } catch (err: any) {
      toast.error(err.message);
    } finally {
      setSyncing(false);
    }
  };

  // Sync All Suppliers Batch
  const handleSyncAll = async () => {
    setSyncingAll(true);
    try {
      const res = await fetch("/api/admin/sync/all", {
        method: "POST",
      });
      const json = await res.json();
      if (!res.ok)
        throw new Error(
          json.message || json.error?.message || "Đồng bộ tất cả thất bại",
        );
      toast.success(json.message || "Đồng bộ toàn bộ nhà cung cấp thành công!");
      if (selectedSupplierId) {
        loadLogsAndSettings(selectedSupplierId);
      }
    } catch (err: any) {
      toast.error(err.message);
    } finally {
      setSyncingAll(false);
    }
  };

  // Save Auto-Sync Settings
  const handleSaveSettings = async () => {
    if (!selectedSupplierId || !syncSettings) return;
    setSavingSettings(true);
    try {
      const res = await fetch(
        `/api/admin/suppliers/${selectedSupplierId}/sync-settings`,
        {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(syncSettings),
        },
      );
      const json = await res.json();
      if (!res.ok)
        throw new Error(
          json.message || json.error?.message || "Lưu cài đặt thất bại",
        );
      toast.success("Đã lưu cấu hình tự động đồng bộ thành công!");
      setSyncSettings(json.data);
    } catch (err: any) {
      toast.error(err.message);
    } finally {
      setSavingSettings(false);
    }
  };

  // Load what a single run actually did (summary + price changes it recorded)
  const openLogDetail = async (log: any) => {
    setDetailLogId(log.id);
    setDetailData(null);
    setDetailLoading(true);
    try {
      const res = await fetch(
        `/api/admin/suppliers/${log.supplierId}/sync-logs/${log.id}`,
      );
      const json = await res.json();
      if (!res.ok)
        throw new Error(
          json.message || json.error?.message || "Không tải được chi tiết",
        );
      setDetailData(json.data);
    } catch (err: any) {
      toast.error(err.message);
      setDetailLogId(null);
    } finally {
      setDetailLoading(false);
    }
  };

  const handleLogPageChange = (next: number) => {
    logPageRef.current = next;
    setLogPage(next);
    if (selectedSupplierId) loadLogsAndSettings(selectedSupplierId, next);
  };

  const handleLogPageSizeChange = (size: number) => {
    logPageSizeRef.current = size;
    logPageRef.current = 1;
    setLogPageSize(size);
    setLogPage(1);
    if (selectedSupplierId) loadLogsAndSettings(selectedSupplierId, 1);
  };

  if (loading && suppliers.length === 0) {
    return (
      <div className="flex items-center justify-center py-24">
        <Loader2 className="h-8 w-8 animate-spin text-primary" />
      </div>
    );
  }

  const selectedSupplier = suppliers.find((s) => s.id === selectedSupplierId);
  // A locked supplier sits outside the scheduler: the settings API reports the
  // effective state (auto off, no schedule) and refuses writes.
  const supplierLocked =
    selectedSupplier?.status === "SUSPENDED" || !!syncSettings?.autoSyncPaused;
  // "Kho nội bộ" reads this same database: the API reports
  // `autoSyncSupported: false` because there is no remote feed to poll.
  const supplierLocal = syncSettings?.autoSyncSupported === false;
  const autoSyncDisabled = supplierLocked || supplierLocal;
  // The list row is enough for the dialog header while the detail request runs.
  const detailLog =
    detailData?.log ?? logs.find((l) => l.id === detailLogId) ?? null;
  // The detail response carries every recorded kind in one list.
  const detailItems = (kind: string) =>
    detailData?.items.filter((item) => item.kind === kind) ?? [];

  return (
    <div className="space-y-6 max-w-6xl mx-auto">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-2xl font-black">Trung Tâm Quản Lý Đồng Bộ</h1>
            {isRefreshing && (
              <Badge
                variant="outline"
                className="text-[10px] text-primary border-primary/30 animate-pulse"
              >
                Đang cập nhật live...
              </Badge>
            )}
          </div>
          <p className="text-xs text-muted-foreground mt-1">
            Theo dõi tiến trình đồng bộ dữ liệu sản phẩm, giá nhập và cập nhật
            trạng thái tự động từ các nhà cung cấp số.
          </p>
        </div>

        <div className="flex items-center gap-2.5">
          <Button
            onClick={() => fetchSuppliersAndLogs({ silent: true })}
            disabled={loading || isRefreshing}
            variant="outline"
            size="sm"
            className="font-bold text-xs gap-1.5 shadow-xs"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${isRefreshing ? "animate-spin" : ""}`}
            />
            Làm mới
          </Button>

          <Button
            onClick={handleSyncAll}
            disabled={syncingAll}
            variant="outline"
            size="sm"
            className="font-bold text-xs gap-1.5 shadow-xs border-primary/30 text-primary hover:bg-primary/5"
          >
            {syncingAll ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Zap className="h-3.5 w-3.5" />
            )}
            Đồng bộ TẤT CẢ NCC (
            {suppliers.filter((s: any) => s.status !== "SUSPENDED").length})
          </Button>

          <Link href="/admin/products">
            <Button size="sm" className="font-bold text-xs gap-1.5 shadow-sm">
              Xem danh sách sản phẩm <ArrowRight className="h-3.5 w-3.5" />
            </Button>
          </Link>
        </div>
      </div>

      {/* Supplier Selector & Quick Action Bar */}
      <div className="rounded-2xl border bg-card p-5 shadow-xs flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="h-10 w-10 rounded-xl bg-primary/10 text-primary flex items-center justify-center font-bold">
            <RefreshCw className="h-5 w-5" />
          </div>
          <div>
            <span className="text-xs font-semibold text-muted-foreground block">
              Đang chọn nhà cung cấp:
            </span>
            <div className="flex items-center gap-2 mt-0.5">
              <select
                value={selectedSupplierId}
                onChange={(e) => {
                  setSelectedSupplierId(e.target.value);
                  // A different supplier means a different log set — start at page 1.
                  logPageRef.current = 1;
                  setLogPage(1);
                  loadLogsAndSettings(e.target.value, 1);
                }}
                className="h-8 rounded-lg border bg-background px-3 text-xs font-bold text-foreground"
              >
                {suppliers.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name} ({s.adapterKey})
                  </option>
                ))}
              </select>
              {selectedSupplier && (
                <Badge variant="outline" className="text-[10px] font-mono">
                  {selectedSupplier.productCount || 0} sản phẩm
                </Badge>
              )}
              {supplierLocal && !supplierLocked && (
                <Badge
                  variant="outline"
                  className="gap-1 border-sky-500/30 bg-sky-500/10 text-[10px] font-bold text-sky-700 dark:text-sky-400"
                >
                  <Layers className="h-3 w-3" /> Kho nội bộ · dữ liệu cục bộ
                </Badge>
              )}
              {supplierLocked && (
                <Badge
                  variant="outline"
                  className="gap-1 border-destructive/40 bg-destructive/10 text-[10px] font-bold text-destructive"
                >
                  <Lock className="h-3 w-3" /> Đang bị khoá · ngừng đồng bộ
                </Badge>
              )}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <Button
            onClick={handleSyncSelected}
            disabled={syncing || supplierLocked}
            title={
              supplierLocked
                ? "Nhà cung cấp đang bị khoá — mở khoá trước khi đồng bộ"
                : undefined
            }
            size="sm"
            className="font-bold text-xs gap-1.5 shadow-sm"
          >
            {syncing ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : supplierLocked ? (
              <Lock className="h-3.5 w-3.5" />
            ) : (
              <Play className="h-3.5 w-3.5" />
            )}
            Đồng bộ ngay cho NCC này
          </Button>
        </div>
      </div>

      {/* Auto-Sync Configuration Box */}
      {syncSettings && (
        <div className="rounded-2xl border bg-card p-5 shadow-xs space-y-4">
          <div className="flex items-center justify-between border-b pb-3">
            <div className="flex items-center gap-2">
              <Settings className="h-4 w-4 text-primary" />
              <h3 className="font-bold text-sm">
                Cấu hình tự động đồng bộ (Background Worker)
              </h3>
            </div>
            {!supplierLocked && syncSettings.nextSyncAt && (
              <span className="text-[11px] text-muted-foreground flex flex-wrap items-center gap-1">
                <Clock className="h-3 w-3" /> Lần chạy kế tiếp của{" "}
                <span className="font-semibold text-foreground">
                  {selectedSupplier?.name ?? "NCC đang chọn"}
                </span>
                :{" "}
                <span className="font-mono font-semibold text-foreground">
                  {new Date(syncSettings.nextSyncAt).toLocaleTimeString(
                    "vi-VN",
                  )}
                </span>
                <NextRunCountdown target={syncSettings.nextSyncAt} />
              </span>
            )}
            {!syncSettings.isAutoSyncEnabled && (
              <span className="text-[11px] text-muted-foreground flex items-center gap-1">
                <Clock className="h-3 w-3" />{" "}
                {supplierLocked
                  ? `${selectedSupplier?.name ?? "NCC đang chọn"} đang bị khoá — hệ thống ngừng đồng bộ, không có lịch chạy`
                  : supplierLocal
                    ? "Kho nội bộ đọc trực tiếp dữ liệu trong hệ thống — chỉ đồng bộ khi bấm tay"
                    : `${selectedSupplier?.name ?? "NCC đang chọn"} không có lịch tự chạy (đang tắt)`}
              </span>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 text-xs items-end">
            <div className="space-y-1.5">
              <label className="font-semibold text-muted-foreground block">
                Trạng thái tự động
              </label>
              <button
                type="button"
                disabled={autoSyncDisabled}
                title={
                  supplierLocked
                    ? "Nhà cung cấp đang bị khoá — mở khoá trước khi bật đồng bộ tự động"
                    : supplierLocal
                      ? "Kho nội bộ không có nguồn từ xa để hẹn giờ — bấm “Đồng bộ ngay” khi cần đối soát tồn kho"
                      : undefined
                }
                onClick={() =>
                  setSyncSettings({
                    ...syncSettings,
                    isAutoSyncEnabled: !syncSettings.isAutoSyncEnabled,
                  })
                }
                className={`w-full h-9 rounded-lg border px-3 text-xs font-bold text-left flex items-center justify-between transition-colors ${
                  supplierLocked
                    ? "bg-amber-500/10 border-amber-500/30 text-amber-700 dark:text-amber-400 cursor-not-allowed"
                    : supplierLocal
                      ? "bg-muted border-muted text-muted-foreground cursor-not-allowed"
                      : syncSettings.isAutoSyncEnabled
                        ? "bg-emerald-500/10 border-emerald-500/30 text-emerald-600"
                        : "bg-muted border-muted text-muted-foreground"
                }`}
              >
                <span>
                  {supplierLocked
                    ? "Đang TẮT · NCC bị khoá"
                    : supplierLocal
                      ? "Cục bộ · không hẹn giờ"
                      : syncSettings.isAutoSyncEnabled
                        ? "Đang BẬT tự động"
                        : "Đang TẮT"}
                </span>
                <span
                  className={`h-2.5 w-2.5 rounded-full ${supplierLocked ? "bg-amber-500" : supplierLocal ? "bg-sky-500" : syncSettings.isAutoSyncEnabled ? "bg-emerald-500" : "bg-muted-foreground"}`}
                />
              </button>
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <label className="font-semibold text-muted-foreground">
                  Tần suất đồng bộ
                </label>
                <span className="text-[10px] text-muted-foreground">
                  {supplierLocal
                    ? "Không áp dụng cho kho nội bộ"
                    : `Áp dụng cho ${selectedSupplier?.name ?? "NCC đang chọn"}`}
                </span>
              </div>
              <select
                value={syncSettings.syncInterval}
                disabled={autoSyncDisabled}
                onChange={(e) =>
                  setSyncSettings({
                    ...syncSettings,
                    syncInterval: Number(e.target.value),
                  })
                }
                className="w-full h-9 rounded-lg border bg-background px-3 text-xs font-bold"
              >
                <option value={60}>1 phút / lần (Thời gian thực)</option>
                <option value={300}>5 phút / lần (Mặc định)</option>
                <option value={900}>15 phút / lần</option>
                <option value={1800}>30 phút / lần</option>
                <option value={3600}>1 giờ / lần</option>
              </select>
            </div>

            <div>
              <Button
                size="sm"
                variant="outline"
                onClick={handleSaveSettings}
                disabled={savingSettings || autoSyncDisabled}
                title={
                  supplierLocked
                    ? "Nhà cung cấp đang bị khoá — mở khoá trước khi đổi cấu hình đồng bộ"
                    : supplierLocal
                      ? "Kho nội bộ không có lịch tự động để cấu hình"
                      : undefined
                }
                className="w-full h-9 text-xs font-bold"
              >
                {savingSettings && (
                  <Loader2 className="mr-2 h-3.5 w-3.5 animate-spin" />
                )}
                Lưu cài đặt đồng bộ
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Sync Logs Table */}
      <div className="rounded-2xl border bg-card p-6 shadow-xs space-y-4">
        <div className="flex items-center justify-between border-b pb-3">
          <div>
            <h3 className="font-bold text-base">
              Nhật ký các lần đồng bộ gần nhất
            </h3>
            <p className="text-xs text-muted-foreground mt-0.5">
              Lịch sử chi tiết các lần quét sản phẩm, biến động giá và thêm mới
              SKU.
            </p>
          </div>
          <Button
            size="sm"
            variant="ghost"
            onClick={() =>
              selectedSupplierId && loadLogsAndSettings(selectedSupplierId)
            }
            className="h-7 text-xs gap-1"
          >
            <RefreshCw className="h-3 w-3" /> Làm mới
          </Button>
        </div>

        {logs.length === 0 ? (
          <div className="py-12 text-center text-xs text-muted-foreground space-y-2">
            <RefreshCw className="h-8 w-8 text-muted-foreground/30 mx-auto" />
            <p>Chưa có lịch sử đồng bộ nào cho nhà cung cấp này.</p>
            <Button
              size="sm"
              variant="outline"
              onClick={handleSyncSelected}
              disabled={supplierLocked}
              title={
                supplierLocked
                  ? "Nhà cung cấp đang bị khoá — mở khoá trước khi đồng bộ"
                  : undefined
              }
              className="text-xs font-bold mt-2"
            >
              Kích hoạt lần đồng bộ đầu tiên
            </Button>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead>
                <tr className="border-b bg-muted/40 text-muted-foreground font-semibold">
                  <th className="py-2.5 px-3">Thời gian bắt đầu</th>
                  <th className="py-2.5 px-3">Thời lượng</th>
                  <th className="py-2.5 px-3">Kích hoạt bởi</th>
                  <th className="py-2.5 px-3 text-center">Tổng SKU</th>
                  <th className="py-2.5 px-3 text-center text-emerald-600">
                    Thêm mới
                  </th>
                  <th className="py-2.5 px-3 text-center text-blue-600">
                    Cập nhật
                  </th>
                  <th className="py-2.5 px-3 text-center text-amber-600">
                    Đổi giá
                  </th>
                  <th className="py-2.5 px-3 text-center text-destructive">
                    Lỗi
                  </th>
                  <th className="py-2.5 px-3 text-center">Trạng thái</th>
                  <th className="py-2.5 px-3 text-center">Chi tiết</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {logs.map((log) => (
                  <tr
                    key={log.id}
                    className="hover:bg-muted/30 transition-colors"
                  >
                    <td className="py-3 px-3 text-foreground font-medium whitespace-nowrap">
                      {new Date(log.startedAt).toLocaleString("vi-VN")}
                    </td>
                    <td className="py-3 px-3 font-mono text-muted-foreground">
                      {log.durationMs
                        ? `${(log.durationMs / 1000).toFixed(1)}s`
                        : "-"}
                    </td>
                    <td className="py-3 px-3">
                      <Badge
                        variant="outline"
                        className="text-[10px] font-mono"
                      >
                        {log.trigger}
                      </Badge>
                    </td>
                    <td className="py-3 px-3 font-bold text-center">
                      {log.totalProducts}
                    </td>
                    <td className="py-3 px-3 text-emerald-600 font-bold text-center">
                      +{log.newProducts}
                    </td>
                    <td className="py-3 px-3 text-blue-600 font-semibold text-center">
                      {log.updatedProducts}
                    </td>
                    <td className="py-3 px-3 text-amber-600 font-bold text-center">
                      {log.priceChangedProducts > 0 ? (
                        <span className="bg-amber-500/10 text-amber-600 px-1.5 py-0.5 rounded">
                          {log.priceChangedProducts}
                        </span>
                      ) : (
                        "0"
                      )}
                    </td>
                    <td className="py-3 px-3 text-destructive font-semibold text-center">
                      {log.failedProducts}
                    </td>
                    <td className="py-3 px-3 text-center">
                      <Badge
                        variant={
                          log.status === "SUCCESS"
                            ? "default"
                            : log.status === "FAILED"
                              ? "destructive"
                              : "secondary"
                        }
                        className="text-[10px]"
                      >
                        {log.status === "SUCCESS"
                          ? "Thành công"
                          : log.status === "FAILED"
                            ? "Thất bại"
                            : log.status}
                      </Badge>
                    </td>
                    <td className="py-3 px-3 text-center">
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => openLogDetail(log)}
                        className="h-7 w-7 p-0 text-muted-foreground hover:text-foreground"
                        title="Xem chi tiết đồng bộ"
                      >
                        <Eye className="h-3.5 w-3.5" />
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {logs.length > 0 && (
          <AdminPagination
            page={logPage}
            totalPages={Math.max(1, Math.ceil(logsTotal / logPageSize))}
            total={logsTotal}
            pageSize={logPageSize}
            pageSizeOptions={[10, 20, 50]}
            itemLabel="lần đồng bộ"
            onPageChange={handleLogPageChange}
            onPageSizeChange={handleLogPageSizeChange}
            className="-mx-6 -mb-6 mt-1 rounded-b-2xl"
          />
        )}
      </div>

      {/* Single Sync Run Detail Dialog */}
      <Dialog
        open={detailLogId !== null}
        onOpenChange={(open) => {
          if (!open) {
            setDetailLogId(null);
            setDetailData(null);
          }
        }}
      >
        <DialogContent className="sm:max-w-3xl w-[92vw] max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="text-base font-bold flex flex-wrap items-center gap-2">
              Chi tiết lần đồng bộ
              {detailLog && (
                <Badge
                  variant={
                    detailLog.status === "SUCCESS"
                      ? "default"
                      : detailLog.status === "FAILED"
                        ? "destructive"
                        : "secondary"
                  }
                  className="text-[10px]"
                >
                  {detailLog.status === "SUCCESS"
                    ? "Thành công"
                    : detailLog.status === "FAILED"
                      ? "Thất bại"
                      : detailLog.status}
                </Badge>
              )}
            </DialogTitle>
            <DialogDescription className="text-xs text-muted-foreground">
              {detailLog
                ? `${new Date(detailLog.startedAt).toLocaleString("vi-VN")} · ${selectedSupplier?.name ?? "Nhà cung cấp"}`
                : "Đang tải chi tiết..."}
            </DialogDescription>
          </DialogHeader>

          {detailLoading && !detailData ? (
            <div className="flex items-center justify-center py-10">
              <Loader2 className="h-6 w-6 animate-spin text-primary" />
            </div>
          ) : detailLog ? (
            <div className="space-y-4 text-xs">
              {/* Run counters */}
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                {[
                  {
                    label: "Tổng SKU quét",
                    value: detailLog.totalProducts ?? 0,
                    tone: "text-foreground",
                  },
                  {
                    label: "Thêm mới",
                    value: `+${detailLog.newProducts ?? 0}`,
                    tone: "text-emerald-600",
                  },
                  {
                    label: "Cập nhật",
                    value: detailLog.updatedProducts ?? 0,
                    tone: "text-blue-600",
                  },
                  {
                    label: "Đổi giá",
                    value: detailLog.priceChangedProducts ?? 0,
                    tone: "text-amber-600",
                  },
                  {
                    label: "Ngừng bán",
                    value: detailLog.deactivatedProducts ?? 0,
                    tone: "text-muted-foreground",
                  },
                  {
                    label: "Lỗi",
                    value: detailLog.failedProducts ?? 0,
                    tone: "text-destructive",
                  },
                ].map((stat) => (
                  <div
                    key={stat.label}
                    className="rounded-xl border bg-muted/30 px-3 py-2"
                  >
                    <span className="block text-[10px] text-muted-foreground">
                      {stat.label}
                    </span>
                    <span className={`block text-base font-black ${stat.tone}`}>
                      {stat.value}
                    </span>
                  </div>
                ))}
              </div>

              {/* Run timeline */}
              <div className="rounded-xl border p-3 space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="text-muted-foreground">Kích hoạt bởi:</span>
                  <Badge variant="outline" className="text-[10px] font-mono">
                    {detailLog.trigger}
                  </Badge>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-muted-foreground">Bắt đầu:</span>
                  <span className="font-semibold">
                    {new Date(detailLog.startedAt).toLocaleString("vi-VN")}
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-muted-foreground">Kết thúc:</span>
                  <span className="font-semibold">
                    {detailLog.finishedAt
                      ? new Date(detailLog.finishedAt).toLocaleString("vi-VN")
                      : "Chưa kết thúc"}
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-muted-foreground">Thời lượng:</span>
                  <span className="font-mono font-semibold">
                    {detailLog.durationMs
                      ? `${(detailLog.durationMs / 1000).toFixed(1)}s`
                      : "-"}
                  </span>
                </div>
              </div>

              {detailLog.error && (
                <div className="rounded-xl border border-destructive/30 bg-destructive/5 p-3 space-y-1">
                  <div className="flex items-center gap-1.5 text-destructive font-semibold text-[11px]">
                    <AlertTriangle className="h-3.5 w-3.5" /> Lỗi ghi nhận được
                  </div>
                  <pre className="text-[10px] font-mono whitespace-pre-wrap max-h-40 overflow-y-auto text-destructive">
                    {detailLog.error}
                  </pre>
                </div>
              )}

              {/* What the run actually changed, per SKU */}
              {!detailData ? (
                <div className="rounded-xl border px-3 py-6 text-center text-[11px] text-muted-foreground">
                  Đang tải danh sách SKU thay đổi...
                </div>
              ) : (
                <Tabs defaultValue="UPDATED" className="gap-0">
                  <TabsList
                    variant="line"
                    className="w-full justify-start overflow-x-auto"
                  >
                    <TabsTrigger value="NEW">
                      Thêm mới ({detailItems("NEW").length})
                    </TabsTrigger>
                    <TabsTrigger value="UPDATED">
                      Cập nhật ({detailItems("UPDATED").length})
                    </TabsTrigger>
                    <TabsTrigger value="PRICE">
                      Đổi giá ({detailData.priceChanges.length})
                    </TabsTrigger>
                    <TabsTrigger value="DEACTIVATED">
                      Ngừng bán ({detailItems("DEACTIVATED").length})
                    </TabsTrigger>
                    <TabsTrigger value="FAILED">
                      Lỗi ({detailItems("FAILED").length})
                    </TabsTrigger>
                  </TabsList>

                  <TabsContent value="NEW" className="pt-3">
                    <SyncItemList
                      items={detailItems("NEW")}
                      empty="Lần chạy này không phát hiện SKU mới."
                    />
                  </TabsContent>

                  <TabsContent value="UPDATED" className="space-y-2 pt-3">
                    <p className="text-[10px] text-muted-foreground">
                      Lần chạy xử lý {detailLog.updatedProducts ?? 0} SKU đã có;{" "}
                      {detailItems("UPDATED").length} SKU có thay đổi tên, giá
                      nhập, tồn kho hoặc trạng thái được liệt kê dưới đây (tối
                      đa 500 dòng).
                    </p>
                    <SyncItemList
                      items={detailItems("UPDATED")}
                      empty="Không SKU nào thay đổi tên, giá nhập, tồn kho hay trạng thái — dữ liệu quét lại giống hệt lần trước."
                    />
                  </TabsContent>

                  <TabsContent value="PRICE" className="pt-3">
                    {detailData.priceChanges.length === 0 ? (
                      <p className="px-3 py-6 text-center text-[11px] text-muted-foreground">
                        Không có sản phẩm nào thay đổi giá nhập / giá bán trong
                        lần đồng bộ này.
                      </p>
                    ) : (
                      <div className="max-h-64 overflow-y-auto rounded-xl border">
                        <table className="w-full text-[11px] text-left">
                          <thead className="sticky top-0 bg-muted/80 backdrop-blur">
                            <tr className="text-muted-foreground font-semibold">
                              <th className="py-2 px-3">Sản phẩm</th>
                              <th className="py-2 px-3 text-right">Giá nhập</th>
                              <th className="py-2 px-3 text-right">Giá bán</th>
                              <th className="py-2 px-3 text-right">
                                Lợi nhuận
                              </th>
                            </tr>
                          </thead>
                          <tbody className="divide-y">
                            {detailData.priceChanges.map((pc) => (
                              <tr key={pc.id} className="hover:bg-muted/30">
                                <td className="py-2 px-3 font-medium text-foreground max-w-[220px] truncate">
                                  {pc.product?.name ?? "-"}
                                </td>
                                <td className="py-2 px-3 text-right font-mono whitespace-nowrap">
                                  {pc.previousCost != null && (
                                    <span className="text-muted-foreground line-through mr-1">
                                      {Number(pc.previousCost).toLocaleString(
                                        "vi-VN",
                                      )}
                                    </span>
                                  )}
                                  <span className="font-bold text-foreground">
                                    {Number(pc.supplierCost).toLocaleString(
                                      "vi-VN",
                                    )}
                                  </span>
                                </td>
                                <td className="py-2 px-3 text-right font-mono whitespace-nowrap">
                                  {pc.previousSellingPrice != null && (
                                    <span className="text-muted-foreground line-through mr-1">
                                      {Number(
                                        pc.previousSellingPrice,
                                      ).toLocaleString("vi-VN")}
                                    </span>
                                  )}
                                  <span className="font-bold text-foreground">
                                    {Number(pc.sellingPrice).toLocaleString(
                                      "vi-VN",
                                    )}
                                  </span>
                                </td>
                                <td className="py-2 px-3 text-right font-semibold text-emerald-600">
                                  {Number(pc.profitRate).toFixed(2)}%
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                        {detailData.priceChangesTruncated && (
                          <p className="px-3 py-2 text-[10px] text-muted-foreground border-t">
                            Chỉ hiển thị 200 thay đổi đầu tiên của lần chạy này.
                          </p>
                        )}
                      </div>
                    )}
                  </TabsContent>

                  <TabsContent value="DEACTIVATED" className="pt-3">
                    <SyncItemList
                      items={detailItems("DEACTIVATED")}
                      empty="Không SKU nào bị ngừng bán trong lần chạy này."
                    />
                  </TabsContent>

                  <TabsContent value="FAILED" className="pt-3">
                    <SyncItemList
                      items={detailItems("FAILED")}
                      empty="Không SKU nào lỗi trong lần chạy này."
                    />
                  </TabsContent>
                </Tabs>
              )}
            </div>
          ) : null}

          <DialogFooter>
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                setDetailLogId(null);
                setDetailData(null);
              }}
              className="text-xs"
            >
              Đóng
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
