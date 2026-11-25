"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import {
  CheckCircle2,
  Copy,
  AlertCircle,
  ShoppingBag,
  ArrowLeft,
  Loader2,
  KeyRound,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { toast } from "sonner";

export function OrderResultClient({ orderCode }: { orderCode: string }) {
  const [order, setOrder] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    async function fetchOrder() {
      try {
        const res = await fetch(`/api/orders/${orderCode}`);
        const data = await res.json();
        if (!res.ok) {
          throw new Error(
            data.error?.message || "Không thể tải thông tin đơn hàng",
          );
        }
        setOrder(data.data);
      } catch (err: any) {
        setError(err.message);
      } finally {
        setLoading(false);
      }
    }
    fetchOrder();
  }, [orderCode]);

  const copyText = (text: string, label: string) => {
    navigator.clipboard.writeText(text);
    toast.success(`Đã sao chép ${label}!`);
  };

  const copyAll = () => {
    if (!order?.credentials) return;
    const all = order.credentials.map((c: any) => c.raw).join("\n");
    navigator.clipboard.writeText(all);
    toast.success("Đã sao chép tất cả thông tin tài khoản!");
  };

  if (loading) {
    return (
      <div className="flex flex-col items-center justify-center py-20 gap-3">
        <Loader2 className="h-8 w-8 animate-spin text-primary" />
        <p className="text-sm text-muted-foreground">
          Đang tải thông tin đơn hàng...
        </p>
      </div>
    );
  }

  if (error || !order) {
    return (
      <div className="rounded-2xl border border-destructive/20 bg-destructive/10 p-8 text-center space-y-4">
        <AlertCircle className="mx-auto h-10 w-10 text-destructive" />
        <h2 className="text-lg font-bold text-destructive">
          Không tìm thấy đơn hàng
        </h2>
        <p className="text-xs text-muted-foreground">
          {error ||
            "Mã đơn hàng không hợp lệ hoặc bạn không có quyền xem đơn hàng này."}
        </p>
        <Button asChild variant="outline" size="sm">
          <Link href="/orders">Về lịch sử đơn hàng</Link>
        </Button>
      </div>
    );
  }

  // A stuck or failed order must never be presented as delivered: the customer
  // needs to know their money is being reconciled instead of waiting forever.
  const isSuccess =
    order.status === "SUCCESS" || order.status === "PARTIALLY_FULFILLED";
  const isVoided = order.status === "VOIDED";
  const isFailed =
    !isVoided &&
    ["FAILED", "REFUNDED", "REFUND_PENDING"].includes(order.status);

  return (
    <div className="space-y-6">
      {/* Status Banner */}
      <div className="rounded-2xl border bg-card p-6 sm:p-8 text-center shadow-sm space-y-3">
        <div
          className={`inline-flex h-14 w-14 items-center justify-center rounded-full mb-1 ${
            isSuccess
              ? "bg-emerald-500/10 text-emerald-600"
              : isFailed || isVoided
                ? "bg-destructive/10 text-destructive"
                : "bg-amber-500/10 text-amber-600"
          }`}
        >
          {isSuccess ? (
            <CheckCircle2 className="h-8 w-8" />
          ) : (
            <AlertCircle className="h-8 w-8" />
          )}
        </div>
        <h1 className="text-2xl font-black">
          {isSuccess
            ? "Đặt hàng thành công!"
            : isVoided
              ? "Đơn hàng đã bị hủy"
              : isFailed
                ? "Đơn hàng không thành công"
                : "Đơn hàng đang được đối soát"}
        </h1>
        <p className="text-xs text-muted-foreground">
          Đơn hàng{" "}
          <span className="font-bold text-foreground">{order.orderCode}</span>{" "}
          {isSuccess
            ? "đã được xử lý và bàn giao tức thì."
            : isVoided
              ? "đã được vô hiệu hóa bởi bộ phận hỗ trợ. Số tiền giữ chỗ (nếu còn) đã được hoàn về ví của bạn."
              : isFailed
                ? "không hoàn tất được. Số tiền giữ chỗ đã được giải phóng về ví của bạn."
                : "đã được ghi nhận nhưng chưa có kết quả cuối cùng từ nhà cung cấp. Hệ thống đang đối soát; số tiền giữ chỗ sẽ được chốt hoặc hoàn lại sau khi đối soát xong. Vui lòng không đặt lại đơn này, bộ phận hỗ trợ sẽ liên hệ nếu cần thêm thông tin."}
        </p>

        <div className="pt-2 flex flex-wrap items-center justify-center gap-3">
          <Badge variant="outline" className="text-xs py-1 px-3">
            Sản phẩm: {order.product.name}
          </Badge>
          <Badge variant="outline" className="text-xs py-1 px-3">
            Số lượng: {order.quantity}
          </Badge>
          <Badge
            variant="outline"
            className="text-xs py-1 px-3 font-bold text-primary"
          >
            Tổng tiền: {Number(order.totalAmount).toLocaleString("vi-VN")}đ
          </Badge>
        </div>
      </div>

      {/* Credentials Block */}
      <div className="rounded-2xl border bg-card p-6 sm:p-8 shadow-sm space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b pb-3">
          <div className="flex items-center gap-2">
            <KeyRound className="h-5 w-5 text-primary" />
            <h3 className="font-bold text-base">
              {isSuccess
                ? "Thông tin tài khoản đã bàn giao"
                : "Thông tin tài khoản"}
            </h3>
          </div>
          {order.credentials.length > 1 && (
            <Button
              size="sm"
              variant="outline"
              onClick={copyAll}
              className="h-8 text-xs gap-1 font-semibold"
            >
              <Copy className="h-3.5 w-3.5" /> Sao chép tất cả
            </Button>
          )}
        </div>

        {order.credentials.length === 0 ? (
          <p className="text-xs text-muted-foreground text-center py-4">
            Chưa có thông tin tài khoản để hiển thị. Đơn hàng đang được đối soát
            với nhà cung cấp.
          </p>
        ) : (
          <Tabs defaultValue="raw" className="gap-3">
            <TabsList>
              <TabsTrigger value="raw">Nội dung gốc</TabsTrigger>
              <TabsTrigger value="parsed">
                Đã tách tài khoản / mật khẩu
              </TabsTrigger>
            </TabsList>

            {/* Tab 1: exactly what the supplier returned, nothing dropped. */}
            <TabsContent value="raw" className="space-y-3">
              {order.credentials.map((cred: any) => (
                <div
                  key={cred.position}
                  className="rounded-xl border bg-muted/40 p-4 space-y-2"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-sans text-[11px] font-semibold text-muted-foreground">
                      Tài khoản #{cred.position}
                    </span>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() =>
                        copyText(cred.raw, `tài khoản #${cred.position}`)
                      }
                      className="h-7 px-2 text-xs gap-1"
                    >
                      <Copy className="h-3 w-3" /> Sao chép dòng này
                    </Button>
                  </div>
                  <pre className="whitespace-pre-wrap break-all rounded-lg border bg-background p-3 font-mono text-xs font-semibold select-all">
                    {cred.raw}
                  </pre>
                </div>
              ))}
            </TabsContent>

            {/* Tab 2: username / password split out of the same line. */}
            <TabsContent value="parsed" className="space-y-3">
              {order.credentials.map((cred: any) => {
                // The supplier line is "user|pass|..." — anything past the second
                // field used to be silently dropped, so surface it instead.
                const extras = String(cred.raw || "")
                  .split("|")
                  .map((part) => part.trim())
                  .slice(2)
                  .filter(Boolean);

                return (
                  <div
                    key={cred.position}
                    className="rounded-xl border bg-muted/40 p-4 space-y-3 font-mono text-xs"
                  >
                    <div className="flex items-center justify-between text-muted-foreground">
                      <span className="font-sans font-semibold text-[11px]">
                        Tài khoản #{cred.position}
                      </span>
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() =>
                          copyText(cred.raw, `tài khoản #${cred.position}`)
                        }
                        className="h-7 px-2 text-xs gap-1"
                      >
                        <Copy className="h-3 w-3" /> Sao chép dòng này
                      </Button>
                    </div>

                    {cred.username && cred.password ? (
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                        <div className="rounded-lg bg-background p-2.5 border flex items-center justify-between">
                          <div className="overflow-hidden">
                            <span className="text-[10px] text-muted-foreground font-sans block">
                              Tài khoản
                            </span>
                            <span className="font-bold truncate select-all">
                              {cred.username}
                            </span>
                          </div>
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => copyText(cred.username, "tài khoản")}
                            className="h-7 w-7 p-0 shrink-0"
                          >
                            <Copy className="h-3.5 w-3.5" />
                          </Button>
                        </div>

                        <div className="rounded-lg bg-background p-2.5 border flex items-center justify-between">
                          <div className="overflow-hidden">
                            <span className="text-[10px] text-muted-foreground font-sans block">
                              Mật khẩu
                            </span>
                            <span className="font-bold truncate select-all">
                              {cred.password}
                            </span>
                          </div>
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => copyText(cred.password, "mật khẩu")}
                            className="h-7 w-7 p-0 shrink-0"
                          >
                            <Copy className="h-3.5 w-3.5" />
                          </Button>
                        </div>

                        {extras.map((extra: string, i: number) => (
                          <div
                            key={i}
                            className="rounded-lg bg-background p-2.5 border flex items-center justify-between sm:col-span-2"
                          >
                            <div className="overflow-hidden">
                              <span className="text-[10px] text-muted-foreground font-sans block">
                                Trường khác #{i + 1}
                              </span>
                              <span className="font-bold break-all select-all">
                                {extra}
                              </span>
                            </div>
                            <Button
                              size="sm"
                              variant="ghost"
                              onClick={() => copyText(extra, "giá trị")}
                              className="h-7 w-7 p-0 shrink-0"
                            >
                              <Copy className="h-3.5 w-3.5" />
                            </Button>
                          </div>
                        ))}
                      </div>
                    ) : (
                      <div className="space-y-2">
                        <div className="rounded-lg bg-background p-3 border font-semibold select-all break-all">
                          {cred.raw}
                        </div>
                        <p className="font-sans text-[10px] text-muted-foreground">
                          Nhà cung cấp trả về một dòng không theo dạng
                          tài&nbsp;khoản|mật&nbsp;khẩu — dùng nội dung gốc ở
                          trên.
                        </p>
                      </div>
                    )}
                  </div>
                );
              })}
            </TabsContent>
          </Tabs>
        )}
      </div>

      {/* Action Footer */}
      <div className="flex items-center justify-between pt-2">
        <Button variant="outline" asChild size="sm">
          <Link href="/orders">
            <ShoppingBag className="mr-2 h-4 w-4" /> Xem tất cả đơn hàng
          </Link>
        </Button>
        <Button asChild size="sm">
          <Link href="/">Tiếp tục mua hàng</Link>
        </Button>
      </div>
    </div>
  );
}
