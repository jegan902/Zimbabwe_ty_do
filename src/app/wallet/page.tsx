import { AlertTriangle } from "lucide-react";
import { WalletClient } from "./wallet-client";

export const dynamic = "force-dynamic";

export default function WalletPage() {
  return (
    <div className="container mx-auto px-4 py-10 sm:px-8 max-w-4xl space-y-8">
      <div>
        <h1 className="text-2xl sm:text-3xl font-black">
          Ví & Nạp tiền tự động
        </h1>
        <p className="text-xs text-muted-foreground mt-1">
          Nạp tiền qua QR tự động cộng vào ví trong 5 giây, bảo mật và đối soát
          chính xác.
        </p>
      </div>

      <div className="flex gap-2.5 rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-3">
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-500" />
        <div className="text-[11px] leading-relaxed text-amber-900 dark:text-amber-200">
          <strong className="font-bold">
            Chỉ được nạp trong khoảng 10.000đ – 100.000.000đ.
          </strong>{" "}
          Ngoài khoảng này hệ thống không tạo được mã QR. Khi chuyển khoản phải
          đúng số tiền và{" "}
          <strong className="font-bold">đúng nội dung chuyển khoản</strong>:
          chuyển thừa, thiếu, sai nội dung hoặc sai số tiền sẽ{" "}
          <strong className="font-bold">
            không được đối soát và không được hoàn tiền
          </strong>
          .
        </div>
      </div>

      <WalletClient />
    </div>
  );
}
