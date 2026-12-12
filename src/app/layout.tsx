import type { Metadata } from "next";
import "./globals.css";
import { AuthProvider } from "@/components/auth/auth-context";
import { Header } from "@/components/layout/header";
import { Footer } from "@/components/layout/footer";
import { Toaster } from "@/components/ui/sonner";
import { CatalogRealtime } from "@/components/portal/catalog-realtime";

export const metadata: Metadata = {
  title: "MKHDigital - Nền tảng Tài Khoản Số Đa Nhà Cung Cấp Tự Động",
  description:
    "Website trung gian phân phối tài khoản số đa nhà cung cấp, thanh toán tự động, bàn giao tức thì",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="vi" className="h-full antialiased font-sans">
      <body className="min-h-full flex flex-col bg-background text-foreground">
        <AuthProvider>
          <CatalogRealtime />
          <Header />
          <main className="flex-1">{children}</main>
          <Footer />
          <Toaster position="top-right" richColors />
        </AuthProvider>
      </body>
    </html>
  );
}
