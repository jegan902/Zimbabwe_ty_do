"use client";

import { useEffect, useState, useCallback } from "react";
import {
  Truck,
  RefreshCw,
  CheckCircle2,
  XCircle,
  AlertTriangle,
  Play,
  Loader2,
  DollarSign,
  Settings,
  KeyRound,
  Plus,
  Trash2,
  Power,
  Eye,
  EyeOff,
  Lock,
  LockOpen,
  PauseCircle,
  Wallet,
  Clock,
  Package,
  Activity,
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
import { cn } from "@/lib/utils";
import { toast } from "sonner";

/** "1440" → "1 ngày", "90" → "1 giờ 30 phút". */
function formatRepeatWindow(minutes: number): string {
  if (!Number.isFinite(minutes) || minutes <= 0) return "—";
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  const mins = Math.round(minutes % 60);
  const parts: string[] = [];
  if (days) parts.push(`${days} ngày`);
  if (hours) parts.push(`${hours} giờ`);
  if (mins) parts.push(`${mins} phút`);
  return parts.join(" ") || "0 phút";
}

type BalanceRunStatus = "QUEUED" | "RUNNING" | "COMPLETED" | "FAILED";

/**
 * One "Kiểm tra số dư" run. The button only enqueues it; the worker refreshes
 * every supplier and then runs the alert scan, so the UI polls this shape.
 */
type BalanceRun = {
  id: string;
  status: BalanceRunStatus;
  message: string;
  refresh: {
    total: number;
    refreshed: number;
    skipped: number;
    failed: number;
  };
  alert: {
    checked: number;
    eligible: number;
    alerted: number;
    suppressed: number;
    skipped: number;
    failed: number;
    recovered: number;
  };
  details: Array<{
    supplierId: string;
    supplierName: string;
    status: string;
    balance?: string;
    error?: string;
    durationMs: number;
  }>;
  createdAt: string;
  finishedAt: string | null;
};

const REFRESH_STATUS_LABEL: Record<string, string> = {
  REFRESHED: "Đã làm mới",
  SKIPPED_STALE: "Bỏ qua (vừa kiểm tra)",
  SKIPPED_BREAKER: "Bỏ qua (đang lỗi kết nối)",
  SKIPPED_UNSUPPORTED: "Không hỗ trợ đọc số dư",
  FAILED: "Lỗi",
};

export default function AdminSuppliersPage() {
  const [suppliers, setSuppliers] = useState<any[]>([]);
  const [availableAdapters, setAvailableAdapters] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [actionLoading, setActionLoading] = useState<string | null>(null);
  const [notifyStatus, setNotifyStatus] = useState<{
    smtpConfigured: boolean;
    recipients: string[];
  } | null>(null);
  const [alertSettings, setAlertSettings] = useState<{
    repeatMinutes: number;
    minRepeatMinutes: number;
    maxRepeatMinutes: number;
  } | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [repeatMinutesInput, setRepeatMinutesInput] = useState("1440");
  const [recipientsInput, setRecipientsInput] = useState("");

  // Async "Kiểm tra số dư" run (queue + worker)
  const [balanceRun, setBalanceRun] = useState<BalanceRun | null>(null);
  const [workerOnline, setWorkerOnline] = useState<boolean | null>(null);

  // Create Supplier modal
  const [createModalOpen, setCreateModalOpen] = useState(false);
  const [newName, setNewName] = useState("");
  const [newAdapterKey, setNewAdapterKey] = useState("quangvinh");
  const [newBaseUrl, setNewBaseUrl] = useState(
    "https://quangvinhmedia.store/api",
  );
  const [newApiKey, setNewApiKey] = useState("");
  const [newProfitType, setNewProfitType] = useState<"PERCENTAGE" | "FIXED">(
    "PERCENTAGE",
  );
  const [newProfitValue, setNewProfitValue] = useState("10");
  const [newAlertThreshold, setNewAlertThreshold] = useState("50000");

  // Edit balance modal
  const [editingSupplier, setEditingSupplier] = useState<any>(null);
  const [newBalance, setNewBalance] = useState("");
  const [newThreshold, setNewThreshold] = useState("");

  // Unlock dialog: "đặt lại" hay "giữ nguyên" các thay đổi thủ công (Ẩn / Không cập nhật)
  const [unlockTarget, setUnlockTarget] = useState<any>(null);
  const [unlockMode, setUnlockMode] = useState<"keep" | "reset">("keep");

  // Edit config / API Key modal
  const [configSupplier, setConfigSupplier] = useState<any>(null);
  const [editApiKey, setEditApiKey] = useState("");
  const [editBaseUrl, setEditBaseUrl] = useState("");
  const [editProfitValue, setEditProfitValue] = useState("");
  const [editAdapterKey, setEditAdapterKey] = useState("quangvinh");

  const fetchSuppliers = useCallback(async (options?: { silent?: boolean }) => {
    if (!options?.silent) {
      setLoading(true);
    } else {
      setIsRefreshing(true);
    }
    try {
      const res = await fetch("/api/admin/suppliers");
      const json = await res.json();
      if (res.ok) {
        if (Array.isArray(json.data)) {
          setSuppliers(json.data);
        } else if (json.data?.suppliers) {
          setSuppliers(json.data.suppliers);
          if (json.data.availableAdapters) {
            setAvailableAdapters(json.data.availableAdapters);
          }
        }
      }
    } catch {
      // Ignored
    } finally {
      setLoading(false);
      setIsRefreshing(false);
    }
  }, []);

  useEffect(() => {
    fetchSuppliers();
  }, [fetchSuppliers]);

  const fetchNotifyStatus = useCallback(async () => {
    try {
      const res = await fetch("/api/admin/notifications");
      const json = await res.json();
      if (res.ok && json.data) {
        setNotifyStatus({
          smtpConfigured: Boolean(json.data.smtpConfigured),
          recipients: Array.isArray(json.data.recipients)
            ? json.data.recipients
            : [],
        });
        const settings = json.data.settings;
        if (settings) {
          setAlertSettings({
            repeatMinutes: Number(settings.repeatMinutes) || 1440,
            minRepeatMinutes: Number(settings.minRepeatMinutes) || 5,
            maxRepeatMinutes: Number(settings.maxRepeatMinutes) || 20160,
          });
        }
      }
    } catch {
      // Ignored: the banner simply stays hidden.
    }
  }, []);

  useEffect(() => {
    fetchNotifyStatus();
  }, [fetchNotifyStatus]);

  const fetchBalanceRun = useCallback(async (runId?: string) => {
    const query = runId ? `?runId=${encodeURIComponent(runId)}` : "";
    const res = await fetch(`/api/admin/notifications/check-balance${query}`, {
      cache: "no-store",
    });
    const json = await res.json();
    if (!res.ok) {
      throw new Error(
        json.message || "Không đọc được trạng thái kiểm tra số dư",
      );
    }
    const run = (json.data?.run ?? null) as BalanceRun | null;
    setBalanceRun(run);
    setWorkerOnline(Boolean(json.data?.workerOnline));
    return run;
  }, []);

  useEffect(() => {
    fetchBalanceRun().catch(() => undefined);
  }, [fetchBalanceRun]);

  /**
   * The queue consumer may live in another process, so SSE cannot be the only
   * channel: poll the run until the worker finishes (or the 2-minute budget runs
   * out, which almost always means no worker is running).
   */
  const waitForBalanceRun = useCallback(
    async (runId: string): Promise<BalanceRun> => {
      const deadline = Date.now() + 120_000;
      let latest: BalanceRun | null = null;

      while (Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 2_000));
        latest = await fetchBalanceRun(runId);
        if (!latest) break;
        if (latest.status !== "QUEUED" && latest.status !== "RUNNING") {
          return latest;
        }
      }

      await fetchBalanceRun(runId).catch(() => undefined);
      throw new Error(
        "Chưa có kết quả sau 2 phút. Kiểm tra tiến trình `npm run worker:sync` và Redis.",
      );
    },
    [fetchBalanceRun],
  );

  // Realtime SSE listener for supplier balance and sync events without full reload flicker
  useEffect(() => {
    const source = new EventSource("/api/realtime");
    source.onmessage = (event) => {
      try {
        const data = JSON.parse(event.data);
        if (
          data.type === "supplier.balance" ||
          data.type === "sync.status" ||
          data.type === "product.synced"
        ) {
          fetchSuppliers({ silent: true });
        }
        if (data.type === "balance.check.finished") {
          fetchBalanceRun().catch(() => undefined);
          fetchSuppliers({ silent: true });
        }
      } catch {}
    };
    return () => source.close();
  }, [fetchSuppliers, fetchBalanceRun]);

  const handleCheckBalanceAlerts = async () => {
    setActionLoading("check-balance-alerts");
    try {
      const res = await fetch("/api/admin/notifications/check-balance", {
        method: "POST",
      });
      const json = await res.json();
      if (!res.ok) {
        throw new Error(json.message || "Không xếp hàng được yêu cầu kiểm tra");
      }

      let run = json.data as BalanceRun;
      setBalanceRun(run);
      setWorkerOnline(
        Boolean((json.data as { workerOnline?: boolean })?.workerOnline),
      );

      if (run.status === "QUEUED" || run.status === "RUNNING") {
        toast.info(json.message || "Đã xếp hàng kiểm tra số dư…", {
          id: "balance-run",
        });
        run = await waitForBalanceRun(run.id);
      }

      if (run.status === "COMPLETED") {
        toast.success(run.message, { id: "balance-run", duration: 6000 });
      } else {
        toast.error(run.message || "Kiểm tra số dư thất bại", {
          id: "balance-run",
        });
      }

      await Promise.all([
        fetchNotifyStatus(),
        fetchSuppliers({ silent: true }),
      ]);
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : "Kiểm tra số dư thất bại",
      );
    } finally {
      setActionLoading(null);
    }
  };

  const handleSaveAlertSettings = async () => {
    setActionLoading("save-alert-settings");
    try {
      const res = await fetch("/api/admin/notifications/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          repeatMinutes: Number(repeatMinutesInput),
          recipients: recipientsInput,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.message || "Lưu cài đặt thất bại");
      toast.success(json.message || "Đã lưu cài đặt cảnh báo số dư");
      setSettingsOpen(false);
      await fetchNotifyStatus();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Lưu cài đặt thất bại");
    } finally {
      setActionLoading(null);
    }
  };

  const handleTestConnection = async (supplierId: string) => {
    setActionLoading(`test-${supplierId}`);
    try {
      const res = await fetch(
        `/api/admin/suppliers/${supplierId}/test-connection`,
        {
          method: "POST",
        },
      );
      const json = await res.json();
      if (!res.ok) {
        throw new Error(
          json.message ||
            json.error?.message ||
            json.error ||
            "Kiểm tra kết nối thất bại",
        );
      }
      toast.success("Đã làm mới số dư và trạng thái kết nối từ nhà cung cấp");
      fetchSuppliers({ silent: true });
    } catch (err: any) {
      toast.error(err.message);
    } finally {
      setActionLoading(null);
    }
  };

  const handleSyncNow = async (supplierId: string) => {
    setActionLoading(`sync-${supplierId}`);
    try {
      const res = await fetch(`/api/admin/suppliers/${supplierId}/sync`, {
        method: "POST",
      });
      const json = await res.json();
      if (!res.ok) {
        throw new Error(
          json.message ||
            json.error?.message ||
            json.error ||
            "Đồng bộ thất bại",
        );
      }
      toast.success(
        `Đồng bộ hoàn tất! ${json.data.newProducts} mới, ${json.data.updatedProducts} cập nhật, ${json.data.priceChangedProducts} đổi giá.`,
      );
      fetchSuppliers({ silent: true });
    } catch (err: any) {
      toast.error(err.message);
    } finally {
      setActionLoading(null);
    }
  };

  const handleSaveBalance = async () => {
    if (!editingSupplier) return;
    setActionLoading("save-balance");
    try {
      const res = await fetch(
        `/api/admin/suppliers/${editingSupplier.id}/balance`,
        {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            balance: Number(newBalance),
            alertThreshold: Number(newThreshold),
          }),
        },
      );
      const json = await res.json();
      if (!res.ok)
        throw new Error(json.error?.message || "Cập nhật số dư thất bại");
      toast.success("Đã cập nhật số dư vốn thành công!");
      setEditingSupplier(null);
      fetchSuppliers({ silent: true });
    } catch (err: any) {
      toast.error(err.message);
    } finally {
      setActionLoading(null);
    }
  };

  const handleSaveConfig = async () => {
    if (!configSupplier) return;
    setActionLoading("save-config");
    try {
      const res = await fetch(`/api/admin/suppliers/${configSupplier.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          apiKey: editApiKey.trim() || undefined,
          baseUrl: editBaseUrl.trim() || undefined,
          profitValue: editProfitValue ? Number(editProfitValue) : undefined,
          adapterKey: editAdapterKey || undefined,
        }),
      });
      const json = await res.json();
      if (!res.ok)
        throw new Error(
          json.message || json.error?.message || "Cập nhật thất bại",
        );
      toast.success("Đã cập nhật API Key & cấu hình nhà cung cấp thành công!");
      setConfigSupplier(null);
      setEditApiKey("");
      fetchSuppliers({ silent: true });
    } catch (err: any) {
      toast.error(err.message);
    } finally {
      setActionLoading(null);
    }
  };

  const handleCreateSupplier = async () => {
    if (!newName.trim() || !newBaseUrl.trim() || !newApiKey.trim()) {
      toast.error("Vui lòng điền đầy đủ Tên, Base URL và API Key");
      return;
    }
    setActionLoading("create-supplier");
    try {
      const res = await fetch("/api/admin/suppliers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: newName.trim(),
          adapterKey: newAdapterKey,
          baseUrl: newBaseUrl.trim(),
          apiKey: newApiKey.trim(),
          profitType: newProfitType,
          profitValue: Number(newProfitValue) || 10,
          alertThreshold: Number(newAlertThreshold) || 50000,
        }),
      });
      const json = await res.json();
      if (!res.ok)
        throw new Error(
          json.message || json.error?.message || "Thêm nhà cung cấp thất bại",
        );
      toast.success(`Đã thêm nhà cung cấp "${newName}" thành công!`);
      setCreateModalOpen(false);
      setNewName("");
      setNewApiKey("");
      fetchSuppliers({ silent: true });
    } catch (err: any) {
      toast.error(err.message);
    } finally {
      setActionLoading(null);
    }
  };

  const handleDeleteSupplier = async (
    supplierId: string,
    supplierName: string,
  ) => {
    if (
      !confirm(
        `Bạn có chắc chắn muốn xóa hoặc vô hiệu hóa nhà cung cấp "${supplierName}"?`,
      )
    )
      return;
    setActionLoading(`delete-${supplierId}`);
    try {
      const res = await fetch(`/api/admin/suppliers/${supplierId}`, {
        method: "DELETE",
      });
      const json = await res.json();
      if (!res.ok)
        throw new Error(
          json.message || json.error?.message || "Thao tác thất bại",
        );
      toast.success(json.message || "Đã xóa nhà cung cấp thành công!");
      fetchSuppliers({ silent: true });
    } catch (err: any) {
      toast.error(err.message);
    } finally {
      setActionLoading(null);
    }
  };

  const applySupplierStatus = async (
    supplier: any,
    nextStatus: "ACTIVE" | "INACTIVE" | "SUSPENDED",
    options?: { resetOverrides?: boolean },
  ) => {
    const res = await fetch(`/api/admin/suppliers/${supplier.id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status: nextStatus, ...options }),
    });
    const json = await res.json();
    if (!res.ok) {
      throw new Error(
        json.message || json.error?.message || "Cập nhật trạng thái thất bại",
      );
    }
    return json.data as {
      status: string;
      overrides?: { released: number; products: number };
    };
  };

  const handleStopSelling = async (supplier: any) => {
    if (
      !confirm(
        `Bạn có chắc chắn muốn NGỪNG BÁN toàn bộ sản phẩm của "${supplier.name}"?\n\nSản phẩm chuyển sang Hết hàng và biến mất khỏi trang bán hàng. Quyết định Ẩn / Không cập nhật bạn đã đặt trên từng sản phẩm vẫn được giữ nguyên.`,
      )
    ) {
      return;
    }

    setActionLoading(`toggle-${supplier.id}`);
    try {
      await applySupplierStatus(supplier, "INACTIVE");
      toast.warning(
        `Đã NGỪNG BÁN "${supplier.name}". Sản phẩm chuyển sang Hết hàng và không thể mua nữa.`,
        { duration: 4000 },
      );
      fetchSuppliers({ silent: true });
    } catch (err: any) {
      toast.error(err.message);
    } finally {
      setActionLoading(null);
    }
  };

  const handleLockSupplier = async (supplier: any) => {
    if (
      !confirm(
        `KHOÁ nhà cung cấp "${supplier.name}"?\n\nToàn bộ sản phẩm của nhà cung cấp này sẽ ngừng bán và hệ thống ngừng đồng bộ dữ liệu từ họ cho tới khi bạn mở khoá.`,
      )
    ) {
      return;
    }

    setActionLoading(`lock-${supplier.id}`);
    try {
      await applySupplierStatus(supplier, "SUSPENDED");
      toast.warning(
        `Đã KHOÁ "${supplier.name}". Sản phẩm ngừng bán và ngừng đồng bộ cho tới khi mở khoá.`,
        { duration: 5000 },
      );
      fetchSuppliers({ silent: true });
    } catch (err: any) {
      toast.error(err.message);
    } finally {
      setActionLoading(null);
    }
  };

  const openUnlockDialog = (supplier: any) => {
    setUnlockMode("keep");
    setUnlockTarget(supplier);
  };

  /**
   * Unlock = chọn "đặt lại" hoặc "giữ nguyên" các quyết định Ẩn / Không cập nhật,
   * rồi kéo dữ liệu mới từ nhà cung cấp về. Thứ tự này quan trọng: reset chạy
   * trước, nên lần đồng bộ đầu tiên đã thấy đúng trạng thái mong muốn.
   */
  const handleUnlock = async () => {
    const target = unlockTarget;
    if (!target) return;

    const reset = unlockMode === "reset";
    setActionLoading(`unlock-${target.id}`);
    try {
      const unlocked = await applySupplierStatus(target, "ACTIVE", {
        resetOverrides: reset,
      });
      setUnlockTarget(null);

      const released = unlocked.overrides?.released ?? 0;
      const prefix = reset
        ? `Đã mở khoá "${target.name}" và đặt lại ${released} thay đổi thủ công`
        : `Đã mở khoá "${target.name}", giữ nguyên thay đổi thủ công`;

      const syncRes = await fetch(`/api/admin/suppliers/${target.id}/sync`, {
        method: "POST",
      });
      const syncJson = await syncRes.json();
      if (!syncRes.ok) {
        toast.warning(
          `${prefix}. Đồng bộ thất bại: ${
            syncJson.message || syncJson.error?.message || "lỗi không xác định"
          }`,
          { duration: 7000 },
        );
      } else {
        toast.success(
          `${prefix}. Đồng bộ xong: ${syncJson.data.newProducts} mới, ${syncJson.data.updatedProducts} cập nhật, ${syncJson.data.priceChangedProducts} đổi giá.`,
          { duration: 6000 },
        );
      }
      fetchSuppliers({ silent: true });
    } catch (err: any) {
      toast.error(err.message);
      fetchSuppliers({ silent: true });
    } finally {
      setActionLoading(null);
    }
  };

  if (loading && suppliers.length === 0) {
    return (
      <div className="flex items-center justify-center py-24">
        <Loader2 className="h-8 w-8 animate-spin text-primary" />
      </div>
    );
  }

  return (
    <div className="space-y-6 max-w-6xl mx-auto">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-2xl font-black">Quản lý Nhà Cung Cấp & Vốn</h1>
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
            Mở rộng kết nối đa nhà cung cấp số, theo dõi kết nối API và hạn mức
            vốn nạp trước.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              setRepeatMinutesInput(
                String(alertSettings?.repeatMinutes ?? 1440),
              );
              setRecipientsInput((notifyStatus?.recipients ?? []).join(", "));
              setSettingsOpen(true);
            }}
            className="font-bold text-xs gap-1.5 shadow-xs"
          >
            <Settings className="h-3.5 w-3.5" />
            Cài đặt cảnh báo
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={handleCheckBalanceAlerts}
            disabled={actionLoading === "check-balance-alerts"}
            className="font-bold text-xs gap-1.5 shadow-xs"
          >
            {actionLoading === "check-balance-alerts" ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <AlertTriangle className="h-3.5 w-3.5" />
            )}
            Kiểm tra số dư
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => fetchSuppliers({ silent: true })}
            disabled={loading || isRefreshing}
            className="font-bold text-xs gap-1.5 shadow-xs"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${isRefreshing ? "animate-spin" : ""}`}
            />
            Làm mới
          </Button>
          <Button
            onClick={() => {
              setNewName("");
              setNewApiKey("");
              setCreateModalOpen(true);
            }}
            size="sm"
            className="font-bold text-xs gap-1.5 shadow-sm"
          >
            <Plus className="h-4 w-4" /> Thêm nhà cung cấp mới
          </Button>
        </div>
      </div>

      {notifyStatus &&
        (!notifyStatus.smtpConfigured ||
          notifyStatus.recipients.length === 0) && (
          <div className="rounded-2xl border border-amber-300 bg-amber-50 p-4 text-amber-900">
            <div className="flex items-start gap-3">
              <AlertTriangle className="h-5 w-5 shrink-0 mt-0.5" />
              <div className="space-y-1">
                <p className="text-sm font-bold">
                  Cảnh báo số dư chưa gửi được email
                </p>
                <p className="text-xs leading-relaxed">
                  {!notifyStatus.smtpConfigured &&
                    "Thiếu cấu hình SMTP (SMTP_HOST / SMTP_USER / SMTP_PASS). "}
                  {notifyStatus.recipients.length === 0 &&
                    "Chưa đặt ADMIN_ALERT_EMAIL. "}
                  Hệ thống vẫn phát hiện số dư dưới ngưỡng nhưng email sẽ ở
                  trạng thái SKIPPED trong bảng EmailNotification.
                </p>
              </div>
            </div>
          </div>
        )}

      {balanceRun &&
        (balanceRun.status === "QUEUED" || balanceRun.status === "RUNNING") && (
          <div className="rounded-2xl border border-primary/30 bg-primary/5 p-4">
            <div className="flex items-start gap-3">
              <Loader2 className="h-5 w-5 shrink-0 mt-0.5 animate-spin text-primary" />
              <div className="space-y-1">
                <p className="text-sm font-bold">
                  {balanceRun.status === "QUEUED"
                    ? "Đã xếp hàng kiểm tra số dư"
                    : "Đang làm mới số dư trực tiếp từ nhà cung cấp"}
                </p>
                <p className="text-xs text-muted-foreground">
                  Worker quét API từng NCC, ghi lại số dư rồi mới chạy cảnh báo
                  — bạn không cần giữ trang mở.
                  {workerOnline === false &&
                    " Chưa thấy worker:sync chạy, job sẽ nằm chờ."}
                </p>
              </div>
            </div>
          </div>
        )}

      {balanceRun && balanceRun.status === "COMPLETED" && (
        <div className="rounded-2xl border bg-card p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm font-bold">Kết quả kiểm tra số dư gần nhất</p>
            <span className="text-[11px] text-muted-foreground">
              {balanceRun.finishedAt
                ? new Date(balanceRun.finishedAt).toLocaleString("vi-VN")
                : ""}
            </span>
          </div>

          <p className="text-xs font-medium">{balanceRun.message}</p>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
            {[
              {
                label: "Làm mới từ NCC",
                value: `${balanceRun.refresh.refreshed}/${balanceRun.refresh.total}`,
                tone: "text-emerald-600",
              },
              {
                label: "Lỗi kết nối NCC",
                value: String(balanceRun.refresh.failed),
                tone: "text-destructive",
              },
              {
                label: "Email đã gửi",
                value: String(balanceRun.alert.alerted),
                tone: "text-amber-600",
              },
              {
                label: "Chờ nhắc lại / bỏ qua",
                value: `${balanceRun.alert.suppressed}/${balanceRun.alert.skipped}`,
                tone: "text-muted-foreground",
              },
            ].map((metric) => (
              <div
                key={metric.label}
                className="rounded-lg border bg-muted/40 p-2.5"
              >
                <span className="text-[10px] text-muted-foreground block">
                  {metric.label}
                </span>
                <span className={`font-black text-sm ${metric.tone}`}>
                  {metric.value}
                </span>
              </div>
            ))}
          </div>

          {balanceRun.details.filter((d) => d.status !== "REFRESHED").length >
            0 && (
            <ul className="space-y-1 text-[11px] text-muted-foreground">
              {balanceRun.details
                .filter((d) => d.status !== "REFRESHED")
                .slice(0, 5)
                .map((detail) => (
                  <li
                    key={detail.supplierId}
                    className="flex flex-wrap items-center gap-1.5"
                  >
                    <span className="font-semibold text-foreground">
                      {detail.supplierName}
                    </span>
                    <span>
                      · {REFRESH_STATUS_LABEL[detail.status] ?? detail.status}
                    </span>
                    {detail.error && (
                      <span className="text-destructive truncate">
                        · {detail.error}
                      </span>
                    )}
                  </li>
                ))}
            </ul>
          )}
        </div>
      )}

      <div className="space-y-6">
        {suppliers.map((s) => {
          const intermediaryUser =
            s.accountProfile?.username || "Chưa xác định";
          const liveBal = Number(
            s.accountProfile?.balance ?? s.balance?.balance ?? 0,
          );
          const isConnected = s.connectionStatus === "CONNECTED";
          const isConnectionError = s.connectionStatus === "ERROR";
          const alertThreshold = Number(s.balance?.alertThreshold || 0);
          const dbBalance = Number(s.balance?.balance || 0);
          const isBelowThreshold =
            alertThreshold > 0 && dbBalance <= alertThreshold;
          // The alert pipeline compares the cached DB balance, but the number the
          // admin reads as money is the live one — colour it on its own terms.
          const isLiveBelowThreshold =
            alertThreshold > 0 && liveBal <= alertThreshold;
          const usagePercent =
            alertThreshold > 0
              ? Math.min(100, Math.max(0, (dbBalance / alertThreshold) * 100))
              : 0;
          const timeoutSeconds =
            Number(s.timeoutMs) > 0
              ? Math.round(Number(s.timeoutMs) / 1000)
              : 0;
          const isTesting = actionLoading === `test-${s.id}`;
          const isSyncing = actionLoading === `sync-${s.id}`;
          const isToggling =
            actionLoading === `toggle-${s.id}` ||
            actionLoading === `lock-${s.id}` ||
            actionLoading === `unlock-${s.id}`;
          const isDeleting = actionLoading === `delete-${s.id}`;

          return (
            <div
              key={s.id}
              className="overflow-hidden rounded-2xl border bg-card shadow-sm transition-shadow hover:shadow-md"
            >
              {/* Header */}
              <div className="flex flex-col gap-4 border-b bg-muted/30 px-5 py-4 lg:flex-row lg:items-center lg:justify-between">
                <div className="flex min-w-0 items-center gap-3.5">
                  <div
                    className={cn(
                      "flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border shadow-xs",
                      s.status === "ACTIVE"
                        ? "border-primary/20 bg-primary/10 text-primary"
                        : "border-border bg-muted text-muted-foreground",
                    )}
                  >
                    <Truck className="h-5 w-5" />
                  </div>
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <h3
                        className="max-w-[18rem] truncate text-base font-bold leading-tight"
                        title={s.name}
                      >
                        {s.name}
                      </h3>
                      <Badge
                        variant="outline"
                        className="h-5 border-primary/25 bg-primary/5 font-mono text-[10px] font-semibold text-primary"
                      >
                        {s.adapterKey}
                      </Badge>
                      {s.status === "ACTIVE" ? (
                        <Badge
                          variant="outline"
                          className="h-5 gap-1 border-emerald-500/30 bg-emerald-500/10 text-[10px] font-bold text-emerald-700 dark:text-emerald-400"
                        >
                          <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                          Đang bán
                        </Badge>
                      ) : s.status === "SUSPENDED" ? (
                        <Badge
                          variant="outline"
                          className="h-5 gap-1 border-destructive/40 bg-destructive/15 text-[10px] font-bold text-destructive"
                        >
                          <Lock className="h-3 w-3" />
                          Đã khoá · ngừng đồng bộ
                        </Badge>
                      ) : (
                        <Badge
                          variant="outline"
                          className="h-5 gap-1 border-amber-500/30 bg-amber-500/10 text-[10px] font-bold text-amber-700 dark:text-amber-400"
                        >
                          <span className="h-1.5 w-1.5 rounded-full bg-amber-500" />
                          Ngừng bán · vẫn đồng bộ
                        </Badge>
                      )}
                      <Badge
                        variant="outline"
                        className={cn(
                          "h-5 gap-1 text-[10px] font-bold",
                          isConnected
                            ? "border-sky-500/30 bg-sky-500/10 text-sky-700 dark:text-sky-400"
                            : isConnectionError
                              ? "border-destructive/30 bg-destructive/10 text-destructive"
                              : "border-border bg-muted text-muted-foreground",
                        )}
                      >
                        <span
                          className={cn(
                            "h-1.5 w-1.5 rounded-full",
                            isConnected
                              ? "bg-sky-500"
                              : isConnectionError
                                ? "bg-destructive"
                                : "bg-muted-foreground/50",
                          )}
                        />
                        {isConnected
                          ? "Đã kết nối API"
                          : isConnectionError
                            ? "Lỗi kết nối"
                            : "Chưa kiểm tra"}
                      </Badge>
                      {isBelowThreshold && (
                        <Badge
                          variant="outline"
                          className="h-5 gap-1 border-amber-500/40 bg-amber-500/10 text-[10px] font-bold text-amber-700 dark:text-amber-500"
                          title={`Số dư ${dbBalance.toLocaleString("vi-VN")}đ / ngưỡng ${alertThreshold.toLocaleString("vi-VN")}đ`}
                        >
                          <AlertTriangle className="h-3 w-3" />
                          Dưới ngưỡng
                        </Badge>
                      )}
                    </div>
                    <p
                      className="mt-1 max-w-[28rem] truncate font-mono text-[11px] text-muted-foreground"
                      title={s.baseUrl}
                    >
                      {s.baseUrl}
                    </p>
                  </div>
                </div>

                <div className="flex shrink-0 items-center gap-2">
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => handleTestConnection(s.id)}
                    disabled={isTesting}
                    className="h-8 gap-1.5 text-xs font-semibold"
                    title="Gọi API nhà cung cấp để lấy số dư và trạng thái kết nối mới nhất"
                  >
                    {isTesting ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <RefreshCw className="h-3.5 w-3.5" />
                    )}
                    Làm mới số dư
                  </Button>
                  <Button
                    size="sm"
                    onClick={() => handleSyncNow(s.id)}
                    disabled={isSyncing || s.status === "SUSPENDED"}
                    title={
                      s.status === "SUSPENDED"
                        ? "Nhà cung cấp đang bị khoá — mở khoá trước khi đồng bộ"
                        : undefined
                    }
                    className="h-8 gap-1.5 text-xs font-bold shadow-sm"
                  >
                    {isSyncing ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Play className="h-3.5 w-3.5" />
                    )}
                    Đồng bộ sản phẩm
                  </Button>
                </div>
              </div>

              <div className="space-y-4 px-5 py-5">
                {s.status === "INACTIVE" && (
                  <div className="flex items-start gap-2.5 rounded-xl border border-amber-500/30 bg-amber-500/[0.06] px-3.5 py-3">
                    <PauseCircle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
                    <div className="min-w-0 space-y-0.5">
                      <p className="text-xs font-bold text-amber-700 dark:text-amber-400">
                        Nhà cung cấp đang ngừng bán
                      </p>
                      <p className="text-[11px] leading-relaxed text-muted-foreground">
                        Sản phẩm của nhà cung cấp này không bán được và không
                        thể hiện lại trên trang bán hàng. Giá/tồn vẫn được đồng
                        bộ bình thường. Bấm “Mở bán lại” để đưa toàn bộ sản phẩm
                        trở lại theo nguồn cung hiện có.
                      </p>
                    </div>
                  </div>
                )}

                {s.status === "SUSPENDED" && (
                  <div className="flex items-start gap-2.5 rounded-xl border border-destructive/30 bg-destructive/5 px-3.5 py-3">
                    <Lock className="mt-0.5 h-4 w-4 shrink-0 text-destructive" />
                    <div className="min-w-0 space-y-0.5">
                      <p className="text-xs font-bold text-destructive">
                        Nhà cung cấp đang bị khoá
                      </p>
                      <p className="text-[11px] leading-relaxed text-muted-foreground">
                        Toàn bộ sản phẩm của nhà cung cấp này ngừng bán và hệ
                        thống ngừng đồng bộ. Bấm “Mở khoá” để chọn đặt lại hay
                        giữ nguyên các thay đổi thủ công, sau đó hệ thống cập
                        nhật lại từ nhà cung cấp.
                      </p>
                    </div>
                  </div>
                )}

                {/* Intermediary account */}
                <div
                  className={cn(
                    "rounded-xl border p-4",
                    isBelowThreshold
                      ? "border-amber-500/30 bg-amber-500/[0.04]"
                      : "border-primary/15 bg-primary/[0.03]",
                  )}
                >
                  <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                    <span className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wide text-primary">
                      <span className="h-1.5 w-1.5 rounded-full bg-primary" />
                      Tài khoản trung gian kết nối
                    </span>
                    <span className="text-[11px] text-muted-foreground">
                      Số dư đọc trực tiếp bằng API Key của bạn
                    </span>
                  </div>

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                    <div className="rounded-lg border bg-card px-3.5 py-3 shadow-xs">
                      <span className="block text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                        Tên tài khoản tại NCC
                      </span>
                      <span
                        className="mt-1 block truncate font-mono text-base font-bold text-primary"
                        title={intermediaryUser}
                      >
                        {intermediaryUser}
                      </span>
                      <span className="mt-0.5 block text-[10px] text-muted-foreground">
                        Xác thực bằng API Key
                      </span>
                    </div>

                    <div className="rounded-lg border bg-card px-3.5 py-3 shadow-xs">
                      <span className="block text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                        Số dư thực tế · Live API
                      </span>
                      <span
                        className={cn(
                          "mt-1 block text-lg font-black tabular-nums leading-tight",
                          isLiveBelowThreshold
                            ? "text-amber-600 dark:text-amber-500"
                            : "text-foreground",
                        )}
                      >
                        {liveBal.toLocaleString("vi-VN")}
                        <span className="ml-0.5 text-xs font-bold text-muted-foreground">
                          đ
                        </span>
                      </span>
                      <span
                        className={cn(
                          "mt-0.5 flex items-center gap-1 text-[10px] font-semibold",
                          liveBal > 0
                            ? "text-emerald-600 dark:text-emerald-400"
                            : "text-amber-600 dark:text-amber-500",
                        )}
                      >
                        {liveBal > 0 ? (
                          <CheckCircle2 className="h-3 w-3" />
                        ) : (
                          <AlertTriangle className="h-3 w-3" />
                        )}
                        {liveBal > 0
                          ? "Đã xác nhận từ profile.php"
                          : "Vốn NCC đang bằng 0"}
                      </span>
                    </div>

                    <div className="rounded-lg border bg-card px-3.5 py-3 shadow-xs">
                      <span className="block text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                        Ngưỡng cảnh báo
                      </span>
                      <span className="mt-1 block text-lg font-black tabular-nums leading-tight text-amber-600 dark:text-amber-500">
                        {alertThreshold.toLocaleString("vi-VN")}
                        <span className="ml-0.5 text-xs font-bold text-muted-foreground">
                          đ
                        </span>
                      </span>
                      <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-muted">
                        <div
                          className={cn(
                            "h-full rounded-full transition-all",
                            isBelowThreshold
                              ? "bg-amber-500"
                              : "bg-emerald-500",
                          )}
                          style={{ width: `${usagePercent}%` }}
                        />
                      </div>
                      <span className="mt-1 block text-[10px] text-muted-foreground">
                        {alertThreshold > 0
                          ? `Số dư DB đạt ${usagePercent.toFixed(0)}% ngưỡng`
                          : "Chưa đặt ngưỡng cảnh báo"}
                      </span>
                    </div>
                  </div>
                </div>

                {/* Metrics */}
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
                  <div className="rounded-xl border bg-muted/30 px-3.5 py-3">
                    <span className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                      <Wallet className="h-3 w-3" /> Số dư vốn trong DB
                    </span>
                    <span className="mt-1 flex items-baseline gap-1.5">
                      <span className="text-base font-black tabular-nums text-foreground">
                        {dbBalance.toLocaleString("vi-VN")}đ
                      </span>
                      <Badge
                        variant="outline"
                        className="h-4 px-1 text-[9px] font-semibold"
                      >
                        {s.balance?.balanceType || "ESTIMATED"}
                      </Badge>
                    </span>
                    <span className="mt-0.5 block text-[10px] text-muted-foreground">
                      {isBelowThreshold ? (
                        <span className="font-semibold text-amber-600 dark:text-amber-500">
                          Thấp hơn ngưỡng cảnh báo
                        </span>
                      ) : (
                        "Trên ngưỡng cảnh báo"
                      )}
                    </span>
                  </div>

                  <div className="rounded-xl border bg-muted/30 px-3.5 py-3">
                    <span className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                      <Package className="h-3 w-3" /> Sản phẩm nguồn
                    </span>
                    <span className="mt-1 block text-base font-black tabular-nums text-foreground">
                      {s.productCount}
                      <span className="ml-1 text-[11px] font-semibold text-muted-foreground">
                        sản phẩm
                      </span>
                    </span>
                    <span className="mt-0.5 block text-[10px] text-muted-foreground">
                      Lợi nhuận:{" "}
                      <span className="font-semibold text-emerald-600 dark:text-emerald-400">
                        +{s.profitValue}%
                      </span>
                    </span>
                  </div>

                  <div className="rounded-xl border bg-muted/30 px-3.5 py-3">
                    <span className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                      <Activity className="h-3 w-3" /> Đồng bộ catalog
                    </span>
                    <span className="mt-1 block text-[13px] font-bold text-foreground">
                      {s.lastSyncAt
                        ? new Date(s.lastSyncAt).toLocaleString("vi-VN")
                        : "Chưa đồng bộ"}
                    </span>
                    <span
                      className={cn(
                        "mt-0.5 block truncate text-[10px]",
                        s.lastSyncError
                          ? "text-destructive"
                          : "text-emerald-600 dark:text-emerald-400",
                      )}
                      title={s.lastSyncError || undefined}
                    >
                      {s.lastSyncError || "Hoạt động bình thường"}
                    </span>
                  </div>

                  <div className="rounded-xl border bg-muted/30 px-3.5 py-3">
                    <span className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                      <Clock className="h-3 w-3" /> Ping API gần nhất
                    </span>
                    <span className="mt-1 block text-[13px] font-bold text-foreground">
                      {s.lastCheckedAt
                        ? new Date(s.lastCheckedAt).toLocaleString("vi-VN")
                        : "Chưa kiểm tra"}
                    </span>
                    <span className="mt-0.5 block text-[10px] text-muted-foreground">
                      Timeout:{" "}
                      {timeoutSeconds > 0 ? `${timeoutSeconds}s` : "mặc định"}
                    </span>
                  </div>
                </div>
              </div>

              {/* Footer actions */}
              <div className="flex flex-col gap-2 border-t bg-muted/20 px-5 py-3 sm:flex-row sm:items-center sm:justify-between">
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => handleDeleteSupplier(s.id, s.name)}
                  disabled={isDeleting}
                  className="h-8 justify-start gap-1.5 px-2 text-xs font-semibold text-muted-foreground hover:bg-destructive/10 hover:text-destructive sm:justify-center"
                  title="Xóa hoặc vô hiệu hóa nhà cung cấp"
                >
                  {isDeleting ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Trash2 className="h-3.5 w-3.5" />
                  )}
                  Xóa nhà cung cấp
                </Button>

                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      setEditingSupplier(s);
                      setNewBalance(s.balance?.balance || "0");
                      setNewThreshold(s.balance?.alertThreshold || "100000");
                    }}
                    className="h-8 gap-1.5 text-xs font-semibold"
                  >
                    <DollarSign className="h-3.5 w-3.5" /> Số dư &amp; Ngưỡng
                  </Button>

                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      setConfigSupplier(s);
                      setEditBaseUrl(s.baseUrl || "");
                      setEditProfitValue(s.profitValue || "10");
                      setEditAdapterKey(s.adapterKey || "quangvinh");
                      setEditApiKey("");
                    }}
                    className="h-8 gap-1.5 text-xs font-semibold"
                  >
                    <Settings className="h-3.5 w-3.5" /> API Key &amp; NCC
                  </Button>

                  {s.status === "ACTIVE" ? (
                    <>
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => handleStopSelling(s)}
                        disabled={isToggling}
                        className="h-8 gap-1.5 text-xs font-bold border-amber-500/40 text-amber-700 hover:bg-amber-500/10 dark:text-amber-400"
                        title="Ngừng bán toàn bộ sản phẩm của nhà cung cấp này (vẫn đồng bộ giá/tồn)"
                      >
                        {isToggling ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <EyeOff className="h-3.5 w-3.5" />
                        )}
                        Ngừng bán
                      </Button>
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => handleLockSupplier(s)}
                        disabled={isToggling}
                        className="h-8 gap-1.5 text-xs font-bold border-destructive/40 text-destructive hover:bg-destructive/10"
                        title="Khoá nhà cung cấp: ngừng bán và ngừng đồng bộ cho tới khi mở khoá"
                      >
                        <Lock className="h-3.5 w-3.5" />
                        Khoá
                      </Button>
                    </>
                  ) : (
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => openUnlockDialog(s)}
                      disabled={isToggling}
                      className="h-8 gap-1.5 text-xs font-bold border-emerald-500/30 text-emerald-600 hover:bg-emerald-500/10 dark:text-emerald-400"
                      title={
                        s.status === "SUSPENDED"
                          ? "Mở khoá: chọn đặt lại hay giữ nguyên thay đổi thủ công rồi đồng bộ lại"
                          : "Mở bán lại: chọn đặt lại hay giữ nguyên thay đổi thủ công rồi đồng bộ lại"
                      }
                    >
                      {isToggling ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : s.status === "SUSPENDED" ? (
                        <LockOpen className="h-3.5 w-3.5" />
                      ) : (
                        <Eye className="h-3.5 w-3.5" />
                      )}
                      {s.status === "SUSPENDED" ? "Mở khoá" : "Mở bán lại"}
                    </Button>
                  )}
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {/* Edit Balance Dialog */}
      {editingSupplier && (
        <Dialog open={true} onOpenChange={() => setEditingSupplier(null)}>
          <DialogContent className="sm:max-w-md">
            <DialogHeader>
              <DialogTitle className="text-base font-bold">
                Điều chỉnh số dư vốn: {editingSupplier.name}
              </DialogTitle>
            </DialogHeader>

            <div className="space-y-4 py-2">
              <div className="space-y-1.5">
                <label className="text-xs font-semibold text-muted-foreground">
                  Số dư vốn hiện tại (VNĐ)
                </label>
                <Input
                  type="number"
                  value={newBalance}
                  onChange={(e) => setNewBalance(e.target.value)}
                  className="h-9 text-sm font-bold"
                />
              </div>

              <div className="space-y-1.5">
                <label className="text-xs font-semibold text-muted-foreground">
                  Ngưỡng cảnh báo số dư thấp (VNĐ)
                </label>
                <Input
                  type="number"
                  value={newThreshold}
                  onChange={(e) => setNewThreshold(e.target.value)}
                  className="h-9 text-sm font-bold"
                />
              </div>
            </div>

            <DialogFooter>
              <Button
                variant="outline"
                onClick={() => setEditingSupplier(null)}
              >
                Hủy
              </Button>
              <Button
                onClick={handleSaveBalance}
                disabled={actionLoading === "save-balance"}
              >
                {actionLoading === "save-balance" && (
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                )}
                Lưu thay đổi
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}

      {/* Edit Config / API Key Dialog */}
      {configSupplier && (
        <Dialog open={true} onOpenChange={() => setConfigSupplier(null)}>
          <DialogContent className="sm:max-w-lg">
            <DialogHeader>
              <DialogTitle className="text-base font-bold flex items-center gap-2">
                <KeyRound className="h-5 w-5 text-primary" />
                Cài đặt API Key & Nhà cung cấp: {configSupplier.name}
              </DialogTitle>
              <DialogDescription className="text-xs">
                Mỗi nhà cung cấp được cấu hình một API Key của bạn để hệ thống
                tự động mua tài khoản số.
              </DialogDescription>
            </DialogHeader>

            <div className="space-y-4 py-2 text-xs">
              <div className="space-y-1.5">
                <label className="font-semibold text-muted-foreground">
                  API Key mới (để trống nếu giữ nguyên)
                </label>
                <Input
                  type="password"
                  value={editApiKey}
                  onChange={(e) => setEditApiKey(e.target.value)}
                  placeholder="Nhập API Key mới từ nhà cung cấp..."
                  className="h-9 font-mono text-xs"
                />
                <p className="text-[11px] text-muted-foreground">
                  API Key được mã hóa AES-256 trước khi lưu vào database và
                  không bao giờ gửi ra trình duyệt.
                </p>
              </div>

              <div className="space-y-1.5">
                <label className="font-semibold text-muted-foreground">
                  Loại Adapter kết nối
                </label>
                <select
                  value={editAdapterKey}
                  onChange={(e) => setEditAdapterKey(e.target.value)}
                  className="w-full h-9 rounded-lg border bg-background px-3 text-xs font-semibold"
                >
                  {availableAdapters.length > 0 ? (
                    availableAdapters.map((a: any) => (
                      <option key={a.key} value={a.key}>
                        {a.name} ({a.key})
                      </option>
                    ))
                  ) : (
                    <>
                      <option value="quangvinh">
                        Quang Vinh Media API (quangvinh)
                      </option>
                      <option value="taphoammo">
                        Tạp Hóa MMO / REST JSON API (taphoammo)
                      </option>
                    </>
                  )}
                </select>
              </div>

              <div className="space-y-1.5">
                <label className="font-semibold text-muted-foreground">
                  API Base URL
                </label>
                <Input
                  type="text"
                  value={editBaseUrl}
                  onChange={(e) => setEditBaseUrl(e.target.value)}
                  placeholder="https://quangvinhmedia.store/api"
                  className="h-9 font-mono text-xs"
                />
              </div>

              <div className="space-y-1.5">
                <label className="font-semibold text-muted-foreground">
                  % Lợi nhuận mặc định cộng vào giá nhập
                </label>
                <Input
                  type="number"
                  value={editProfitValue}
                  onChange={(e) => setEditProfitValue(e.target.value)}
                  placeholder="10"
                  className="h-9 font-bold text-xs"
                />
                <p className="text-[11px] text-muted-foreground">
                  Ví dụ: 10% nghĩa là giá nhập 100.000đ sẽ tự động bán ra
                  110.000đ.
                </p>
              </div>
            </div>

            <DialogFooter>
              <Button variant="outline" onClick={() => setConfigSupplier(null)}>
                Hủy
              </Button>
              <Button
                onClick={handleSaveConfig}
                disabled={actionLoading === "save-config"}
              >
                {actionLoading === "save-config" && (
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                )}
                Lưu cấu hình
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}

      {/* Create Supplier Dialog */}
      {createModalOpen && (
        <Dialog open={true} onOpenChange={() => setCreateModalOpen(false)}>
          <DialogContent className="sm:max-w-lg">
            <DialogHeader>
              <DialogTitle className="text-base font-bold flex items-center gap-2">
                <Truck className="h-5 w-5 text-primary" />
                Thêm Nhà Cung Cấp Mới
              </DialogTitle>
              <DialogDescription className="text-xs">
                Mở rộng kết nối tới nhà cung cấp số mới để đồng bộ sản phẩm và
                tự động đặt hàng.
              </DialogDescription>
            </DialogHeader>

            <div className="space-y-4 py-2 text-xs">
              <div className="space-y-1.5">
                <label className="font-semibold text-muted-foreground">
                  Tên nhà cung cấp *
                </label>
                <Input
                  type="text"
                  required
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  placeholder="Ví dụ: Tạp Hóa MMO, Chợ Số 247..."
                  className="h-9 text-xs font-semibold"
                />
              </div>

              <div className="space-y-1.5">
                <label className="font-semibold text-muted-foreground">
                  Loại Adapter kết nối *
                </label>
                <select
                  value={newAdapterKey}
                  onChange={(e) => {
                    const selected = e.target.value;
                    setNewAdapterKey(selected);
                    const found = availableAdapters.find(
                      (a: any) => a.key === selected,
                    );
                    if (found?.defaultBaseUrl) {
                      setNewBaseUrl(found.defaultBaseUrl);
                    }
                  }}
                  className="w-full h-9 rounded-lg border bg-background px-3 text-xs font-semibold"
                >
                  {availableAdapters.length > 0 ? (
                    availableAdapters.map((a: any) => (
                      <option key={a.key} value={a.key}>
                        {a.name} ({a.key})
                      </option>
                    ))
                  ) : (
                    <>
                      <option value="taphoammo">
                        Tạp Hóa MMO / REST JSON API (taphoammo)
                      </option>
                      <option value="quangvinh">
                        Quang Vinh Media API (quangvinh)
                      </option>
                    </>
                  )}
                </select>
                <p className="text-[11px] text-muted-foreground">
                  Mỗi nhà cung cấp sử dụng một adapter chuẩn hóa dữ liệu tài
                  khoản, danh mục và đơn hàng.
                </p>
              </div>

              <div className="space-y-1.5">
                <label className="font-semibold text-muted-foreground">
                  API Base URL *
                </label>
                <Input
                  type="text"
                  required
                  value={newBaseUrl}
                  onChange={(e) => setNewBaseUrl(e.target.value)}
                  placeholder="https://taphoammo.net/api"
                  className="h-9 font-mono text-xs"
                />
              </div>

              <div className="space-y-1.5">
                <label className="font-semibold text-muted-foreground">
                  API Key của bạn tại nhà cung cấp *
                </label>
                <Input
                  type="password"
                  required
                  value={newApiKey}
                  onChange={(e) => setNewApiKey(e.target.value)}
                  placeholder="Nhập API Key cung cấp bởi đối tác..."
                  className="h-9 font-mono text-xs"
                />
                <p className="text-[11px] text-muted-foreground">
                  Khóa API được mã hóa an toàn bằng AES-256 trước khi lưu.
                </p>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <label className="font-semibold text-muted-foreground">
                    Loại lợi nhuận
                  </label>
                  <select
                    value={newProfitType}
                    onChange={(e) => setNewProfitType(e.target.value as any)}
                    className="w-full h-9 rounded-lg border bg-background px-3 text-xs font-semibold"
                  >
                    <option value="PERCENTAGE">Phần trăm (%)</option>
                    <option value="FIXED">Số tiền cố định (VNĐ)</option>
                  </select>
                </div>

                <div className="space-y-1.5">
                  <label className="font-semibold text-muted-foreground">
                    Giá trị lợi nhuận (
                    {newProfitType === "PERCENTAGE" ? "%" : "VNĐ"})
                  </label>
                  <Input
                    type="number"
                    value={newProfitValue}
                    onChange={(e) => setNewProfitValue(e.target.value)}
                    placeholder="10"
                    className="h-9 font-bold text-xs"
                  />
                </div>
              </div>

              <div className="space-y-1.5">
                <label className="font-semibold text-muted-foreground">
                  Ngưỡng cảnh báo số dư vốn thấp (VNĐ)
                </label>
                <Input
                  type="number"
                  value={newAlertThreshold}
                  onChange={(e) => setNewAlertThreshold(e.target.value)}
                  placeholder="50000"
                  className="h-9 font-bold text-xs"
                />
              </div>
            </div>

            <DialogFooter>
              <Button
                variant="outline"
                onClick={() => setCreateModalOpen(false)}
              >
                Hủy
              </Button>
              <Button
                onClick={handleCreateSupplier}
                disabled={actionLoading === "create-supplier"}
              >
                {actionLoading === "create-supplier" && (
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                )}
                Tạo Nhà Cung Cấp
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}

      {/* Balance Alert Settings Dialog */}
      {settingsOpen && (
        <Dialog open={true} onOpenChange={() => setSettingsOpen(false)}>
          <DialogContent className="sm:max-w-md">
            <DialogHeader>
              <DialogTitle className="text-base font-bold flex items-center gap-2">
                <Settings className="h-5 w-5 text-primary" />
                Cài đặt cảnh báo số dư
              </DialogTitle>
              <DialogDescription className="text-xs">
                Áp dụng cho email gửi tới{" "}
                {notifyStatus?.recipients.join(", ") || "ADMIN_ALERT_EMAIL"}.
              </DialogDescription>
            </DialogHeader>

            <div className="space-y-4 py-2">
              <div className="space-y-1.5">
                <label className="text-xs font-semibold text-muted-foreground">
                  Email nhận cảnh báo
                </label>
                <Input
                  value={recipientsInput}
                  onChange={(e) => setRecipientsInput(e.target.value)}
                  placeholder="admin@digishop.com, ke-toan@digishop.com"
                  className="h-9 text-sm"
                />
                <p className="text-[11px] text-muted-foreground">
                  Nhiều email cách nhau bởi dấu phẩy (tối đa 5). Để trống sẽ
                  dùng biến môi trường{" "}
                  <span className="font-mono">ADMIN_ALERT_EMAIL</span>.
                </p>
              </div>

              <div className="space-y-1.5">
                <label className="text-xs font-semibold text-muted-foreground">
                  Nhắc lại sau mỗi (phút)
                </label>
                <Input
                  type="number"
                  min={alertSettings?.minRepeatMinutes ?? 5}
                  max={alertSettings?.maxRepeatMinutes ?? 20160}
                  value={repeatMinutesInput}
                  onChange={(e) => setRepeatMinutesInput(e.target.value)}
                  className="h-9 text-sm font-bold"
                />
                <p className="text-[11px] text-muted-foreground">
                  = {formatRepeatWindow(Number(repeatMinutesInput))}. Lần đầu
                  khi số dư vừa xuống ngưỡng luôn gửi ngay, sau đó mới tính chu
                  kỳ này.
                </p>
              </div>

              <div className="flex flex-wrap gap-1.5">
                {[
                  { label: "15 phút", value: 15 },
                  { label: "1 giờ", value: 60 },
                  { label: "6 giờ", value: 360 },
                  { label: "12 giờ", value: 720 },
                  { label: "1 ngày", value: 1440 },
                  { label: "3 ngày", value: 4320 },
                ].map((preset) => (
                  <Button
                    key={preset.value}
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-7 text-[11px] font-semibold"
                    onClick={() => setRepeatMinutesInput(String(preset.value))}
                  >
                    {preset.label}
                  </Button>
                ))}
              </div>

              <p className="text-[11px] text-muted-foreground bg-muted/40 rounded-lg p-2.5 border">
                Giới hạn {alertSettings?.minRepeatMinutes ?? 5} –{" "}
                {alertSettings?.maxRepeatMinutes ?? 20160} phút. Hiện tại:{" "}
                {formatRepeatWindow(alertSettings?.repeatMinutes ?? 1440)}.
              </p>
            </div>

            <DialogFooter>
              <Button variant="outline" onClick={() => setSettingsOpen(false)}>
                Hủy
              </Button>
              <Button
                onClick={handleSaveAlertSettings}
                disabled={actionLoading === "save-alert-settings"}
              >
                {actionLoading === "save-alert-settings" && (
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                )}
                Lưu cài đặt
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}

      {/* Unlock dialog: đặt lại hay giữ nguyên các thay đổi thủ công */}
      {unlockTarget && (
        <Dialog
          open={true}
          onOpenChange={() => {
            if (actionLoading !== `unlock-${unlockTarget.id}`) {
              setUnlockTarget(null);
            }
          }}
        >
          <DialogContent className="sm:max-w-lg">
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2 text-base font-bold">
                <LockOpen className="h-4 w-4 shrink-0 text-emerald-600" />
                {unlockTarget.status === "SUSPENDED"
                  ? "Mở khoá"
                  : "Mở bán lại"}{" "}
                <span className="truncate">“{unlockTarget.name}”</span>
              </DialogTitle>
              <DialogDescription className="text-xs leading-relaxed">
                Chọn cách xử lý các thay đổi thủ công (Ẩn / Không cập nhật) trên
                sản phẩm của nhà cung cấp này. Sau đó hệ thống đồng bộ lại toàn
                bộ sản phẩm từ nhà cung cấp.
              </DialogDescription>
            </DialogHeader>

            <div className="space-y-2 py-1">
              {[
                {
                  value: "keep" as const,
                  title: "Giữ nguyên thay đổi hiện tại",
                  description:
                    "Sản phẩm đang Ẩn vẫn Ẩn, sản phẩm đang Không cập nhật vẫn đóng băng. Chỉ sản phẩm đủ nguồn cung được mở bán lại.",
                },
                {
                  value: "reset" as const,
                  title: "Đặt lại thay đổi thủ công",
                  description:
                    "Bỏ mọi trạng thái Ẩn / Không cập nhật trên sản phẩm của nhà cung cấp này; trạng thái được tính lại hoàn toàn theo dữ liệu nhà cung cấp.",
                },
              ].map((option) => {
                const active = unlockMode === option.value;
                return (
                  <button
                    key={option.value}
                    type="button"
                    onClick={() => setUnlockMode(option.value)}
                    className={cn(
                      "w-full rounded-xl border px-3.5 py-3 text-left transition-colors",
                      active
                        ? "border-primary/40 bg-primary/5"
                        : "border-border bg-card hover:bg-muted/50",
                    )}
                  >
                    <span className="flex items-center gap-2">
                      <span
                        className={cn(
                          "flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-full border",
                          active
                            ? "border-primary"
                            : "border-muted-foreground/40",
                        )}
                      >
                        {active && (
                          <span className="h-1.5 w-1.5 rounded-full bg-primary" />
                        )}
                      </span>
                      <span className="text-xs font-bold">{option.title}</span>
                    </span>
                    <span className="mt-1 block pl-6 text-[11px] leading-relaxed text-muted-foreground">
                      {option.description}
                    </span>
                  </button>
                );
              })}
            </div>

            <DialogFooter>
              <Button
                variant="outline"
                onClick={() => setUnlockTarget(null)}
                disabled={actionLoading === `unlock-${unlockTarget.id}`}
              >
                Hủy
              </Button>
              <Button
                onClick={handleUnlock}
                disabled={actionLoading === `unlock-${unlockTarget.id}`}
              >
                {actionLoading === `unlock-${unlockTarget.id}` && (
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                )}
                {unlockTarget.status === "SUSPENDED"
                  ? "Mở khoá & đồng bộ"
                  : "Mở bán lại & đồng bộ"}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}
