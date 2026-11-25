"use client";

import { useCallback, useEffect, useState } from "react";
import {
  Ban,
  Eye,
  History,
  Loader2,
  Package,
  RefreshCw,
  Trash2,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { AdminPagination } from "@/components/admin/admin-pagination";
import { toast } from "sonner";

type StockItemStatusFilter = "ALL" | "AVAILABLE" | "SOLD" | "VOID";

interface StockItem {
  id: string;
  status: "AVAILABLE" | "SOLD" | "VOID";
  masked: string;
  orderCode: string | null;
  soldAt: string | null;
  createdAt: string;
  batch: { id: string; fileName: string | null };
}

interface StockBatch {
  id: string;
  fileName: string | null;
  totalLines: number;
  imported: number;
  duplicates: number;
  invalid: number;
  status: string;
  importedBy: string | null;
  createdAt: string;
  finishedAt: string | null;
  /** Rows of this upload that can still be deleted (sold rows are kept). */
  remaining: number;
}

interface ItemsPayload {
  items: StockItem[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
  batches: StockBatch[];
  counts: Record<"AVAILABLE" | "SOLD" | "VOID", number>;
}

interface RevealedItem {
  id: string;
  status: string;
  orderCode: string | null;
  soldAt: string | null;
  credential: string;
}

const STATUS_TABS: Array<{ value: StockItemStatusFilter; label: string }> = [
  { value: "ALL", label: "Tất cả" },
  { value: "AVAILABLE", label: "Còn hàng" },
  { value: "SOLD", label: "Đã bán" },
  { value: "VOID", label: "Đã huỷ" },
];

type PanelView = "items" | "history";

const VIEW_TABS: Array<{
  value: PanelView;
  label: string;
  icon: typeof Package;
}> = [
  { value: "items", label: "Tài khoản", icon: Package },
  { value: "history", label: "Lịch sử nhập", icon: History },
];

function formatDateTime(value: string | null): string {
  if (!value) return "—";
  return new Date(value).toLocaleString("vi-VN");
}

function statusBadge(status: StockItem["status"]) {
  if (status === "AVAILABLE") {
    return (
      <Badge className="bg-emerald-500/10 text-[10px] text-emerald-600 hover:bg-emerald-500/10">
        Còn hàng
      </Badge>
    );
  }
  if (status === "SOLD") {
    return <Badge className="text-[10px]">Đã bán</Badge>;
  }
  return (
    <Badge variant="destructive" className="text-[10px]">
      Đã huỷ
    </Badge>
  );
}

function batchBadge(status: string) {
  if (status === "COMPLETED") {
    return (
      <Badge className="bg-emerald-500/10 text-[10px] text-emerald-600 hover:bg-emerald-500/10">
        Hoàn tất
      </Badge>
    );
  }
  if (status === "PARTIAL") {
    return (
      <Badge className="bg-amber-500/10 text-[10px] text-amber-600 hover:bg-amber-500/10">
        Một phần
      </Badge>
    );
  }
  if (status === "FAILED") {
    return (
      <Badge variant="destructive" className="text-[10px]">
        Thất bại
      </Badge>
    );
  }
  return (
    <Badge variant="outline" className="text-[10px]">
      Đang nhập
    </Badge>
  );
}

/**
 * Detail view under one product row: batches, the item list and the
 * void/reveal actions. Loads on mount so the parent table stays cheap.
 */
export function StockItemsPanel({
  productId,
  canReveal,
  onChanged,
}: {
  productId: string;
  canReveal: boolean;
  onChanged: () => void;
}) {
  const [view, setView] = useState<PanelView>("items");
  const [status, setStatus] = useState<StockItemStatusFilter>("ALL");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [data, setData] = useState<ItemsPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [actingId, setActingId] = useState<string | null>(null);
  const [pendingVoidId, setPendingVoidId] = useState<string | null>(null);
  const [pendingBatchId, setPendingBatchId] = useState<string | null>(null);
  const [busyBatchId, setBusyBatchId] = useState<string | null>(null);
  const [pendingPurge, setPendingPurge] = useState(false);
  const [purging, setPurging] = useState(false);
  const [revealed, setRevealed] = useState<RevealedItem | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams({
        productId,
        status,
        page: String(page),
        limit: String(pageSize),
      });
      const res = await fetch(`/api/admin/stock/items?${params.toString()}`);
      const json = await res.json();
      if (!res.ok)
        throw new Error(json.message || "Không tải được danh sách tài khoản");
      setData(json.data as ItemsPayload);
    } catch (err) {
      toast.error(
        err instanceof Error
          ? err.message
          : "Không tải được danh sách tài khoản",
      );
    } finally {
      setLoading(false);
    }
  }, [productId, status, page, pageSize]);

  useEffect(() => {
    load();
  }, [load]);

  const handleVoid = async (item: StockItem) => {
    if (pendingVoidId !== item.id) {
      // Two-step confirm without an extra modal: the second click really voids.
      setPendingVoidId(item.id);
      return;
    }

    setActingId(item.id);
    try {
      const res = await fetch(`/api/admin/stock/items/${item.id}/void`, {
        method: "POST",
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.message || "Huỷ tài khoản thất bại");
      toast.success("Đã huỷ tài khoản khỏi kho");
      setPendingVoidId(null);
      await load();
      onChanged();
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : "Huỷ tài khoản thất bại",
      );
    } finally {
      setActingId(null);
    }
  };

  /** Deletes the still-unsold accounts of one upload; sold ones are kept. */
  const handleClearBatch = async (batch: StockBatch) => {
    if (pendingBatchId !== batch.id) {
      // Two-step confirm without an extra modal: the second click really deletes.
      setPendingBatchId(batch.id);
      return;
    }

    setBusyBatchId(batch.id);
    try {
      const res = await fetch(`/api/admin/stock/batches/${batch.id}`, {
        method: "DELETE",
      });
      const json = await res.json();
      if (!res.ok)
        throw new Error(json.message || "Xoá tài khoản của lần nhập thất bại");
      toast.success(json.message || "Đã xoá tài khoản của lần nhập");
      setPendingBatchId(null);
      await load();
      onChanged();
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : "Xoá tài khoản thất bại",
      );
    } finally {
      setBusyBatchId(null);
    }
  };

  /**
   * Purges the sold accounts of this product. Orders keep their own encrypted
   * copy, so buyers still see what they bought.
   */
  const handlePurgeSold = async () => {
    if (!pendingPurge) {
      setPendingPurge(true);
      return;
    }

    setPurging(true);
    try {
      const res = await fetch(
        `/api/admin/stock/items/sold?productId=${encodeURIComponent(productId)}`,
        { method: "DELETE" },
      );
      const json = await res.json();
      if (!res.ok)
        throw new Error(json.message || "Xoá tài khoản đã bán thất bại");
      toast.success(json.message || "Đã xoá tài khoản đã bán");
      setPendingPurge(false);
      // The last page may no longer exist once the rows are gone.
      if (page !== 1) setPage(1);
      else await load();
      onChanged();
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : "Xoá tài khoản đã bán thất bại",
      );
    } finally {
      setPurging(false);
    }
  };

  const handleReveal = async (item: StockItem) => {
    setActingId(item.id);
    try {
      const res = await fetch(`/api/admin/stock/items/${item.id}/reveal`, {
        method: "POST",
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.message || "Không xem được tài khoản");
      setRevealed(json.data as RevealedItem);
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : "Không xem được tài khoản",
      );
    } finally {
      setActingId(null);
    }
  };

  const items = data?.items ?? [];
  const batches = data?.batches ?? [];
  const total = data?.total ?? 0;
  const totalImported = batches.reduce((sum, batch) => sum + batch.imported, 0);
  const counts = data?.counts;
  const allCount = counts ? counts.AVAILABLE + counts.SOLD + counts.VOID : 0;

  return (
    <div className="space-y-3 rounded-xl border bg-muted/20 p-3">
      {/* Tab switch: the item list vs. the import history */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b pb-2">
        <div className="flex items-center gap-1">
          {VIEW_TABS.map((tab) => {
            const Icon = tab.icon;
            return (
              <button
                key={tab.value}
                type="button"
                onClick={() => setView(tab.value)}
                className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-[11px] font-bold transition-colors ${
                  view === tab.value
                    ? "bg-primary text-primary-foreground"
                    : "text-muted-foreground hover:bg-muted"
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                {tab.label}
                {tab.value === "history" && batches.length > 0 && (
                  <span className="rounded bg-black/10 px-1 text-[10px]">
                    {batches.length}
                  </span>
                )}
              </button>
            );
          })}
        </div>
        <Button
          size="sm"
          variant="ghost"
          onClick={load}
          disabled={loading}
          className="h-7 text-[11px] font-bold gap-1"
        >
          <RefreshCw className={`h-3 w-3 ${loading ? "animate-spin" : ""}`} />{" "}
          Làm mới
        </Button>
      </div>

      {view === "history" ? (
        batches.length === 0 ? (
          <p className="py-6 text-center text-[11px] text-muted-foreground">
            Chưa có lần nhập nào.
          </p>
        ) : (
          <div className="space-y-2">
            <p className="text-[11px] text-muted-foreground">
              {batches.length.toLocaleString("vi-VN")} lần nhập gần nhất ·{" "}
              <span className="font-bold text-emerald-600">
                +{totalImported.toLocaleString("vi-VN")}
              </span>{" "}
              tài khoản
            </p>
            <div className="max-h-80 overflow-auto">
              <table className="w-full text-left text-[11px]">
                <thead className="sticky top-0 bg-card">
                  <tr className="border-b text-[10px] font-semibold text-muted-foreground">
                    <th className="py-1.5 px-2">File nhập</th>
                    <th className="py-1.5 px-2 text-right">Dòng</th>
                    <th className="py-1.5 px-2 text-right">Đã nhập</th>
                    <th className="py-1.5 px-2 text-right">Trùng</th>
                    <th className="py-1.5 px-2 text-right">Lỗi</th>
                    <th className="py-1.5 px-2">Trạng thái</th>
                    <th className="py-1.5 px-2">Thời gian</th>
                    <th className="py-1.5 px-2 text-right">Thao tác</th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {batches.map((batch) => (
                    <tr key={batch.id} className="hover:bg-card/60">
                      <td className="py-2 px-2">
                        <span className="block max-w-48 truncate font-mono font-semibold">
                          {batch.fileName || "không tên"}
                        </span>
                      </td>
                      <td className="py-2 px-2 text-right text-muted-foreground">
                        {batch.totalLines.toLocaleString("vi-VN")}
                      </td>
                      <td className="py-2 px-2 text-right font-bold text-emerald-600">
                        +{batch.imported.toLocaleString("vi-VN")}
                      </td>
                      <td
                        className={`py-2 px-2 text-right ${
                          batch.duplicates > 0
                            ? "text-amber-600"
                            : "text-muted-foreground"
                        }`}
                      >
                        {batch.duplicates.toLocaleString("vi-VN")}
                      </td>
                      <td
                        className={`py-2 px-2 text-right ${
                          batch.invalid > 0
                            ? "text-destructive"
                            : "text-muted-foreground"
                        }`}
                      >
                        {batch.invalid.toLocaleString("vi-VN")}
                      </td>
                      <td className="py-2 px-2">{batchBadge(batch.status)}</td>
                      <td className="py-2 px-2 text-muted-foreground">
                        {formatDateTime(batch.createdAt)}
                        {batch.finishedAt && (
                          <span className="block text-[10px] opacity-70">
                            xong {formatDateTime(batch.finishedAt)}
                          </span>
                        )}
                      </td>
                      <td className="py-2 px-2">
                        <div className="flex items-center justify-end">
                          <Button
                            size="sm"
                            variant={
                              pendingBatchId === batch.id
                                ? "destructive"
                                : "ghost"
                            }
                            onClick={() => handleClearBatch(batch)}
                            disabled={
                              batch.remaining === 0 || busyBatchId === batch.id
                            }
                            className={`h-6 gap-1 px-1.5 text-[10px] font-bold whitespace-nowrap disabled:text-muted-foreground ${
                              pendingBatchId === batch.id
                                ? ""
                                : "text-destructive"
                            }`}
                            title={
                              batch.remaining === 0
                                ? "Không còn tài khoản nào để xoá (đã bán hết)"
                                : `Xoá ${batch.remaining} tài khoản chưa bán của lần nhập này`
                            }
                          >
                            {busyBatchId === batch.id ? (
                              <Loader2 className="h-3 w-3 animate-spin" />
                            ) : (
                              <Trash2 className="h-3 w-3" />
                            )}
                            {batch.remaining === 0
                              ? "Đã bán hết"
                              : pendingBatchId === batch.id
                                ? `Xác nhận xoá ${batch.remaining}?`
                                : `Xoá ${batch.remaining}`}
                          </Button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )
      ) : (
        <>
          {/* Status filter + sold-rows cleanup (inside the item tab) */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1">
              {STATUS_TABS.map((tab) => {
                const count =
                  tab.value === "ALL" ? allCount : (counts?.[tab.value] ?? 0);
                return (
                  <button
                    key={tab.value}
                    type="button"
                    onClick={() => {
                      setStatus(tab.value);
                      setPage(1);
                      setPendingPurge(false);
                    }}
                    className={`rounded-md px-2 py-1 text-[11px] font-bold transition-colors ${
                      status === tab.value
                        ? "bg-primary text-primary-foreground"
                        : "text-muted-foreground hover:bg-muted"
                    }`}
                  >
                    {tab.label}
                    {counts && (
                      <span className="ml-1 opacity-70">
                        {count.toLocaleString("vi-VN")}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
            {counts && counts.SOLD > 0 && (
              <Button
                size="sm"
                variant={pendingPurge ? "destructive" : "ghost"}
                onClick={handlePurgeSold}
                disabled={purging}
                className={`h-7 gap-1 text-[11px] font-bold ${
                  pendingPurge ? "" : "text-destructive"
                }`}
                title="Xoá vĩnh viễn tài khoản đã bán khỏi kho (đơn hàng vẫn giữ bản sao)"
              >
                {purging ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : (
                  <Trash2 className="h-3 w-3" />
                )}
                {pendingPurge
                  ? `Xác nhận xoá ${counts.SOLD.toLocaleString("vi-VN")}?`
                  : `Xoá đã bán (${counts.SOLD.toLocaleString("vi-VN")})`}
              </Button>
            )}
          </div>

          {loading && items.length === 0 ? (
            <div className="flex items-center justify-center py-6">
              <Loader2 className="h-5 w-5 animate-spin text-primary" />
            </div>
          ) : items.length === 0 ? (
            <p className="py-6 text-center text-[11px] text-muted-foreground">
              Không có tài khoản nào ở trạng thái này.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-[11px]">
                <thead>
                  <tr className="border-b text-[10px] font-semibold text-muted-foreground">
                    <th className="py-1.5 px-2">Tài khoản (đã che)</th>
                    <th className="py-1.5 px-2">File nhập</th>
                    <th className="py-1.5 px-2">Trạng thái</th>
                    <th className="py-1.5 px-2">Đơn hàng</th>
                    <th className="py-1.5 px-2">Thời gian</th>
                    <th className="py-1.5 px-2 text-right">Thao tác</th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {items.map((item) => (
                    <tr key={item.id} className="hover:bg-card/60">
                      <td className="py-2 px-2 font-mono font-semibold">
                        {item.masked}
                      </td>
                      <td className="py-2 px-2 text-muted-foreground">
                        <span className="block max-w-36 truncate">
                          {item.batch.fileName || "—"}
                        </span>
                      </td>
                      <td className="py-2 px-2">{statusBadge(item.status)}</td>
                      <td className="py-2 px-2 font-mono">
                        {item.orderCode ? (
                          <span className="text-foreground">
                            {item.orderCode}
                          </span>
                        ) : (
                          <span className="text-muted-foreground">—</span>
                        )}
                      </td>
                      <td className="py-2 px-2 text-muted-foreground">
                        {item.status === "SOLD"
                          ? formatDateTime(item.soldAt)
                          : formatDateTime(item.createdAt)}
                      </td>
                      <td className="py-2 px-2">
                        <div className="flex items-center justify-end gap-1">
                          {canReveal && (
                            <Button
                              size="sm"
                              variant="ghost"
                              onClick={() => handleReveal(item)}
                              disabled={actingId === item.id}
                              className="h-6 px-1.5 text-[10px] font-bold gap-1"
                              title="Xem nội dung gốc (ghi audit log)"
                            >
                              <Eye className="h-3 w-3" /> Xem
                            </Button>
                          )}
                          {item.status === "AVAILABLE" && (
                            <Button
                              size="sm"
                              variant={
                                pendingVoidId === item.id
                                  ? "destructive"
                                  : "ghost"
                              }
                              onClick={() => handleVoid(item)}
                              disabled={actingId === item.id}
                              className="h-6 px-1.5 text-[10px] font-bold gap-1"
                              title="Huỷ tài khoản này khỏi kho"
                            >
                              {actingId === item.id ? (
                                <Loader2 className="h-3 w-3 animate-spin" />
                              ) : (
                                <Ban className="h-3 w-3" />
                              )}
                              {pendingVoidId === item.id ? "Xác nhận?" : "Huỷ"}
                            </Button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {total > 0 && (
            <AdminPagination
              page={page}
              totalPages={data?.totalPages ?? 1}
              total={total}
              pageSize={pageSize}
              pageSizeOptions={[10, 20, 50]}
              itemLabel="tài khoản"
              loading={loading}
              onPageChange={setPage}
              onPageSizeChange={(size) => {
                setPageSize(size);
                setPage(1);
              }}
              className="-mx-3 -mb-3 rounded-b-xl bg-card/40"
            />
          )}
        </>
      )}

      <Dialog
        open={Boolean(revealed)}
        onOpenChange={(next) => !next && setRevealed(null)}
      >
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle className="text-sm">Nội dung tài khoản</DialogTitle>
            <DialogDescription className="text-[11px]">
              Mỗi lần xem đều được ghi vào audit log cùng tài khoản quản trị.
            </DialogDescription>
          </DialogHeader>
          {revealed && (
            <div className="space-y-2">
              <pre className="whitespace-pre-wrap break-all rounded-lg border bg-muted/40 p-3 font-mono text-xs">
                {revealed.credential}
              </pre>
              <div className="flex items-center justify-between text-[11px] text-muted-foreground">
                <span>
                  {revealed.orderCode
                    ? `Đơn ${revealed.orderCode}`
                    : "Chưa bán"}{" "}
                  · {formatDateTime(revealed.soldAt)}
                </span>
                <Button
                  size="sm"
                  variant="outline"
                  className="h-7 text-[11px] font-bold"
                  onClick={() => {
                    navigator.clipboard
                      .writeText(revealed.credential)
                      .then(() => toast.success("Đã copy tài khoản"))
                      .catch(() =>
                        toast.error("Trình duyệt không cho phép copy"),
                      );
                  }}
                >
                  Copy
                </Button>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
