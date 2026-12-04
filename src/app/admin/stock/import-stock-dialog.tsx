"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  FileText,
  FolderPlus,
  Loader2,
  PackagePlus,
  Upload,
  XCircle,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { toast } from "sonner";

export interface CategoryOption {
  id: string;
  name: string;
  slug: string;
  status?: string;
  _count?: { products: number };
}

interface ProductOption {
  id: string;
  name: string;
  sellingPrice: string;
  stock: number | null;
  status: string;
}

export interface ImportedResult {
  batchId: string;
  totalLines: number;
  imported: number;
  duplicates: number;
  invalid: number;
  warnings: number;
  availableAfter: number;
}

/** Quick import launched from a product row: skips the first two steps. */
export interface ImportPreset {
  productId: string;
  productName: string;
  categoryId: string | null;
}

interface ImportStockDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  categories: CategoryOption[];
  onCategoryCreated: (category: CategoryOption) => void;
  onImported: (
    result: ImportedResult,
    product: { id: string; name: string },
  ) => void;
  preset?: ImportPreset | null;
}

const MAX_PREVIEW_LINES = 6;

/** Mirrors the server-side mask so a preview never leaks a password. */
function maskLine(raw: string): string {
  const [account, ...rest] = raw.split("|");
  const value = account.trim();
  const maskedAccount =
    value.length <= 4
      ? `${value.slice(0, 1)}***`
      : `${value.slice(0, 3)}***${value.slice(-1)}`;
  return rest.length > 0 ? `${maskedAccount} | ••••••` : maskedAccount;
}

interface FilePreview {
  total: number;
  invalid: number;
  warnings: number;
  sample: string[];
}

/** Same rules as `parseStockFile` on the server, minus the encryption work. */
function analyzeText(text: string): FilePreview {
  const normalized = text.replace(/^\uFEFF/, "");
  const rows = normalized.split(/\r\n|\r|\n/);

  let total = 0;
  let invalid = 0;
  let warnings = 0;
  const sample: string[] = [];

  for (const value of rows) {
    const raw = value.trim();
    if (!raw) continue;
    total += 1;

    if (
      raw.length > 500 ||
      /[\u0000-\u0008\u000B\u000C\u000E-\u001F]/.test(raw)
    ) {
      invalid += 1;
      continue;
    }
    if (!raw.includes("|")) warnings += 1;
    if (sample.length < MAX_PREVIEW_LINES) sample.push(maskLine(raw));
  }

  return { total, invalid, warnings, sample };
}

function formatPrice(value: string | number): string {
  return `${Number(value).toLocaleString("vi-VN")} đ`;
}

export function ImportStockDialog({
  open,
  onOpenChange,
  categories,
  onCategoryCreated,
  onImported,
  preset,
}: ImportStockDialogProps) {
  const [step, setStep] = useState<1 | 2 | 3 | 4>(1);

  // Step 1 — category
  const [categoryId, setCategoryId] = useState("");
  const [newCategoryName, setNewCategoryName] = useState("");
  const [creatingCategory, setCreatingCategory] = useState(false);

  // Step 2 — product
  const [products, setProducts] = useState<ProductOption[]>([]);
  const [productsLoading, setProductsLoading] = useState(false);
  const [productId, setProductId] = useState("");
  const [newProductName, setNewProductName] = useState("");
  const [newProductPrice, setNewProductPrice] = useState("");
  const [creatingProduct, setCreatingProduct] = useState(false);

  // Step 3 — file
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<FilePreview | null>(null);
  const [importing, setImporting] = useState(false);

  // Step 4 — result
  const [result, setResult] = useState<ImportedResult | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const reset = useCallback(() => {
    setStep(1);
    setCategoryId("");
    setNewCategoryName("");
    setProducts([]);
    setProductId("");
    setNewProductName("");
    setNewProductPrice("");
    setFile(null);
    setPreview(null);
    setImporting(false);
    setResult(null);
  }, []);

  useEffect(() => {
    if (!open) return;
    reset();
    if (!preset) return;

    // Quick import from a product row: product and category are already known,
    // so jump straight to the file step with the product preselected.
    setStep(3);
    setProductId(preset.productId);
    setCategoryId(preset.categoryId ?? "");
    setProducts([
      {
        id: preset.productId,
        name: preset.productName,
        sellingPrice: "0",
        stock: null,
        status: "ACTIVE",
      },
    ]);
  }, [open, preset, reset]);

  // Products of the chosen category are loaded lazily when step 2 opens.
  useEffect(() => {
    if (!open || step !== 2 || !categoryId) return;

    let cancelled = false;
    setProductsLoading(true);

    fetch(
      `/api/admin/products?categoryId=${encodeURIComponent(categoryId)}&limit=100`,
    )
      .then(async (res) => {
        const json = await res.json();
        if (cancelled) return;
        if (!res.ok) throw new Error(json.message || "Không tải được sản phẩm");
        setProducts(json.data?.products ?? []);
      })
      .catch((err: Error) => {
        if (!cancelled) toast.error(err.message);
      })
      .finally(() => {
        if (!cancelled) setProductsLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [open, step, categoryId]);

  const selectedCategory = categories.find((c) => c.id === categoryId) ?? null;
  const selectedProduct = products.find((p) => p.id === productId) ?? null;

  const handleCreateCategory = async () => {
    const name = newCategoryName.trim();
    if (!name) {
      toast.error("Nhập tên thể loại mới");
      return;
    }

    setCreatingCategory(true);
    try {
      const res = await fetch("/api/admin/categories", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.message || "Tạo thể loại thất bại");

      const created = json.data as CategoryOption;
      onCategoryCreated(created);
      setCategoryId(created.id);
      setNewCategoryName("");
      toast.success(`Đã tạo thể loại "${created.name}"`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Tạo thể loại thất bại");
    } finally {
      setCreatingCategory(false);
    }
  };

  const handleCreateProduct = async () => {
    const name = newProductName.trim();
    const price = Number(newProductPrice);

    if (!name) {
      toast.error("Nhập tên sản phẩm mới");
      return;
    }
    if (!Number.isFinite(price) || price <= 0) {
      toast.error("Nhập giá bán lớn hơn 0");
      return;
    }

    setCreatingProduct(true);
    try {
      const res = await fetch("/api/admin/products", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name,
          categoryId,
          pricingMode: "MANUAL",
          sellingPrice: price,
          supplierCost: 0,
          profitType: "PERCENTAGE",
          profitValue: 0,
          // Cửa hàng nội bộ luôn đếm được tồn kho, không dùng chế độ "vô hạn".
          stock: 0,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.message || "Tạo sản phẩm thất bại");

      const created = json.data as {
        id: string;
        name: string;
        sellingPrice: string;
        stock: number | null;
        status: string;
      };
      const option: ProductOption = {
        id: created.id,
        name: created.name,
        sellingPrice: created.sellingPrice,
        stock: created.stock,
        status: created.status,
      };
      setProducts((current) => [option, ...current]);
      setProductId(option.id);
      setNewProductName("");
      setNewProductPrice("");
      toast.success(`Đã tạo sản phẩm "${option.name}"`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Tạo sản phẩm thất bại");
    } finally {
      setCreatingProduct(false);
    }
  };

  const handleFileChange = async (next: File | null) => {
    setFile(next);
    setPreview(null);
    if (!next) return;

    if (next.size === 0) {
      toast.error("File đang rỗng");
      return;
    }
    if (next.size > 5 * 1024 * 1024) {
      toast.error("File vượt quá 5MB, vui lòng chia nhỏ");
      return;
    }

    try {
      setPreview(analyzeText(await next.text()));
    } catch {
      toast.error("Không đọc được nội dung file");
    }
  };

  const handleImport = async () => {
    if (!file || !productId) return;

    setImporting(true);
    try {
      const form = new FormData();
      form.append("file", file);
      form.append("productId", productId);

      const res = await fetch("/api/admin/stock/import", {
        method: "POST",
        body: form,
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.message || "Nhập kho thất bại");

      const imported = json.data as ImportedResult;
      setResult(imported);
      setStep(4);
      onImported(imported, {
        id: productId,
        name: selectedProduct?.name ?? "",
      });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Nhập kho thất bại");
    } finally {
      setImporting(false);
    }
  };

  const canGoNext =
    step === 1
      ? Boolean(categoryId)
      : step === 2
        ? Boolean(productId)
        : Boolean(file);

  return (
    <Dialog open={open} onOpenChange={importing ? undefined : onOpenChange}>
      <DialogContent className="sm:max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base">
            <Upload className="h-4 w-4 text-primary" />
            Nhập kho tài khoản
          </DialogTitle>
          <DialogDescription>
            Mỗi dòng trong file là một tài khoản. Chọn thể loại → sản phẩm → tải
            file lên.
          </DialogDescription>
        </DialogHeader>

        {/* Step indicator */}
        <div className="flex items-center gap-1.5 text-[11px] font-semibold">
          {[
            { index: 1, label: "Thể loại" },
            { index: 2, label: "Sản phẩm" },
            { index: 3, label: "Tải file" },
          ].map((item, position) => (
            <div key={item.index} className="flex items-center gap-1.5">
              {position > 0 && (
                <span className="text-muted-foreground/40">→</span>
              )}
              <span
                className={
                  step === item.index
                    ? "rounded-full bg-primary px-2.5 py-1 text-primary-foreground"
                    : step > item.index
                      ? "rounded-full bg-emerald-500/10 px-2.5 py-1 text-emerald-600"
                      : "rounded-full bg-muted px-2.5 py-1 text-muted-foreground"
                }
              >
                {step > item.index ? "✓ " : `${item.index}. `}
                {item.label}
              </span>
            </div>
          ))}
        </div>

        {/* Step 1 — category */}
        {step === 1 && (
          <div className="space-y-3">
            <Label className="text-xs font-bold">Chọn thể loại có sẵn</Label>
            <div className="max-h-56 overflow-y-auto rounded-xl border divide-y">
              {categories.length === 0 && (
                <p className="p-4 text-xs text-muted-foreground">
                  Chưa có thể loại nào — tạo thể loại đầu tiên bên dưới.
                </p>
              )}
              {categories.map((category) => (
                <button
                  key={category.id}
                  type="button"
                  onClick={() => setCategoryId(category.id)}
                  className={`flex w-full items-center justify-between gap-2 px-3 py-2.5 text-left text-xs transition-colors ${
                    categoryId === category.id
                      ? "bg-primary/10 font-bold text-primary"
                      : "hover:bg-muted/50"
                  }`}
                >
                  <span className="truncate">{category.name}</span>
                  <span className="shrink-0 text-[10px] text-muted-foreground">
                    {category._count?.products ?? 0} sản phẩm
                  </span>
                </button>
              ))}
            </div>

            <div className="rounded-xl border border-dashed p-3 space-y-2">
              <Label className="flex items-center gap-1.5 text-xs font-bold">
                <FolderPlus className="h-3.5 w-3.5" /> Hoặc tạo thể loại mới
              </Label>
              <div className="flex gap-2">
                <Input
                  value={newCategoryName}
                  onChange={(event) => setNewCategoryName(event.target.value)}
                  placeholder="VD: Tài khoản Netflix"
                  className="h-8 text-xs"
                  onKeyDown={(event) => {
                    if (event.key === "Enter") handleCreateCategory();
                  }}
                />
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={handleCreateCategory}
                  disabled={creatingCategory}
                  className="h-8 shrink-0 text-xs font-bold"
                >
                  {creatingCategory ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <FolderPlus className="h-3.5 w-3.5" />
                  )}
                  Tạo
                </Button>
              </div>
            </div>
          </div>
        )}

        {/* Step 2 — product */}
        {step === 2 && (
          <div className="space-y-3">
            <Label className="text-xs font-bold">
              Sản phẩm thuộc thể loại: {selectedCategory?.name ?? "—"}
            </Label>
            <div className="max-h-56 overflow-y-auto rounded-xl border divide-y">
              {productsLoading && (
                <p className="flex items-center gap-2 p-4 text-xs text-muted-foreground">
                  <Loader2 className="h-3.5 w-3.5 animate-spin" /> Đang tải sản
                  phẩm...
                </p>
              )}
              {!productsLoading && products.length === 0 && (
                <p className="p-4 text-xs text-muted-foreground">
                  Thể loại này chưa có sản phẩm — tạo sản phẩm mới bên dưới.
                </p>
              )}
              {products.map((product) => (
                <button
                  key={product.id}
                  type="button"
                  onClick={() => setProductId(product.id)}
                  className={`flex w-full items-center justify-between gap-2 px-3 py-2.5 text-left text-xs transition-colors ${
                    productId === product.id
                      ? "bg-primary/10 font-bold text-primary"
                      : "hover:bg-muted/50"
                  }`}
                >
                  <span className="truncate">{product.name}</span>
                  <span className="flex shrink-0 items-center gap-2 text-[10px] text-muted-foreground">
                    <span>{formatPrice(product.sellingPrice)}</span>
                    <Badge variant="outline" className="text-[10px]">
                      tồn: {product.stock ?? "∞"}
                    </Badge>
                  </span>
                </button>
              ))}
            </div>

            <div className="rounded-xl border border-dashed p-3 space-y-2">
              <Label className="flex items-center gap-1.5 text-xs font-bold">
                <PackagePlus className="h-3.5 w-3.5" /> Hoặc tạo sản phẩm mới
              </Label>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <Input
                  value={newProductName}
                  onChange={(event) => setNewProductName(event.target.value)}
                  placeholder="Tên sản phẩm"
                  className="h-8 text-xs"
                />
                <Input
                  value={newProductPrice}
                  onChange={(event) => setNewProductPrice(event.target.value)}
                  placeholder="Giá bán (đ)"
                  type="number"
                  min={0}
                  className="h-8 text-xs"
                />
              </div>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={handleCreateProduct}
                disabled={creatingProduct}
                className="h-8 w-full text-xs font-bold"
              >
                {creatingProduct ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <PackagePlus className="h-3.5 w-3.5" />
                )}
                Tạo và chọn sản phẩm này
              </Button>
            </div>
          </div>
        )}

        {/* Step 3 — file */}
        {step === 3 && (
          <div className="space-y-3">
            <div className="rounded-xl border bg-muted/30 p-3 text-[11px] text-muted-foreground">
              Nhập kho cho:{" "}
              <span className="font-bold text-foreground">
                {selectedProduct?.name ?? "—"}
              </span>{" "}
              <span className="text-muted-foreground/60">·</span>{" "}
              {selectedCategory?.name ?? "—"}
            </div>

            <div
              role="button"
              tabIndex={0}
              onClick={() => fileInputRef.current?.click()}
              onKeyDown={(event) => {
                if (event.key === "Enter" || event.key === " ") {
                  fileInputRef.current?.click();
                }
              }}
              className="flex cursor-pointer flex-col items-center justify-center gap-1.5 rounded-xl border-2 border-dashed p-6 text-center transition-colors hover:border-primary/50 hover:bg-primary/5"
            >
              <FileText className="h-7 w-7 text-muted-foreground/60" />
              <p className="text-xs font-bold">
                {file ? file.name : "Bấm để chọn file .txt / .csv"}
              </p>
              <p className="text-[10px] text-muted-foreground">
                Tối đa 5MB · mỗi dòng một tài khoản · dạng user|pass
              </p>
              <input
                ref={fileInputRef}
                type="file"
                accept=".txt,.csv,text/plain,text/csv"
                className="hidden"
                onChange={(event) =>
                  handleFileChange(event.target.files?.[0] ?? null)
                }
              />
            </div>

            {preview && (
              <div className="space-y-2">
                <div className="grid grid-cols-3 gap-2 text-center">
                  <div className="rounded-lg border bg-card p-2">
                    <p className="text-lg font-black">{preview.total}</p>
                    <p className="text-[10px] text-muted-foreground">
                      dòng tài khoản
                    </p>
                  </div>
                  <div className="rounded-lg border bg-card p-2">
                    <p className="text-lg font-black text-destructive">
                      {preview.invalid}
                    </p>
                    <p className="text-[10px] text-muted-foreground">
                      dòng lỗi
                    </p>
                  </div>
                  <div className="rounded-lg border bg-card p-2">
                    <p className="text-lg font-black text-amber-600">
                      {preview.warnings}
                    </p>
                    <p className="text-[10px] text-muted-foreground">
                      thiếu dấu |
                    </p>
                  </div>
                </div>

                {preview.warnings > 0 && (
                  <p className="flex items-start gap-1.5 rounded-lg bg-amber-500/10 p-2 text-[11px] text-amber-700">
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    {preview.warnings} dòng không có dấu | phân tách user/pass —
                    vẫn nhập được nhưng người mua sẽ thấy nguyên dòng.
                  </p>
                )}

                <div className="rounded-lg border bg-muted/20 p-2">
                  <p className="mb-1 text-[10px] font-bold text-muted-foreground">
                    Xem trước (đã che mật khẩu)
                  </p>
                  <pre className="whitespace-pre-wrap break-all font-mono text-[11px] leading-5">
                    {preview.sample.join("\n") || "—"}
                  </pre>
                </div>
              </div>
            )}
          </div>
        )}

        {/* Step 4 — result */}
        {step === 4 && result && (
          <div className="space-y-3">
            <div
              className={`flex items-start gap-2 rounded-xl border p-3 text-xs ${
                result.imported > 0
                  ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-700"
                  : "border-destructive/30 bg-destructive/10 text-destructive"
              }`}
            >
              {result.imported > 0 ? (
                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
              ) : (
                <XCircle className="mt-0.5 h-4 w-4 shrink-0" />
              )}
              <div>
                <p className="font-bold">
                  {result.imported > 0
                    ? `Đã nhập ${result.imported.toLocaleString("vi-VN")} tài khoản`
                    : "Không có tài khoản mới nào được nhập"}
                </p>
                <p className="mt-0.5 text-[11px] opacity-80">
                  Tồn khả dụng sau nhập:{" "}
                  {result.availableAfter.toLocaleString("vi-VN")}
                </p>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2 text-center sm:grid-cols-4">
              {[
                { label: "Tổng dòng", value: result.totalLines, tone: "" },
                {
                  label: "Đã nhập",
                  value: result.imported,
                  tone: "text-emerald-600",
                },
                {
                  label: "Trùng lặp",
                  value: result.duplicates,
                  tone: "text-amber-600",
                },
                {
                  label: "Dòng lỗi",
                  value: result.invalid,
                  tone: "text-destructive",
                },
              ].map((cell) => (
                <div key={cell.label} className="rounded-lg border bg-card p-2">
                  <p className={`text-lg font-black ${cell.tone}`}>
                    {cell.value.toLocaleString("vi-VN")}
                  </p>
                  <p className="text-[10px] text-muted-foreground">
                    {cell.label}
                  </p>
                </div>
              ))}
            </div>

            {result.duplicates > 0 && (
              <p className="text-[11px] text-muted-foreground">
                Tài khoản trùng lặp đã có trong kho từ trước nên được bỏ qua
                (không tính thêm tồn).
              </p>
            )}
          </div>
        )}

        <DialogFooter className="flex-row justify-between gap-2 sm:justify-between">
          <div>
            {step > 1 && step < 4 && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setStep((step - 1) as 1 | 2)}
                disabled={importing}
                className="text-xs font-bold"
              >
                <ArrowLeft className="h-3.5 w-3.5" /> Quay lại
              </Button>
            )}
          </div>

          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => onOpenChange(false)}
              disabled={importing}
              className="text-xs font-bold"
            >
              {step === 4 ? "Đóng" : "Huỷ"}
            </Button>

            {step === 3 && (
              <Button
                type="button"
                size="sm"
                onClick={handleImport}
                disabled={!file || importing || !preview || preview.total === 0}
                className="text-xs font-bold"
              >
                {importing ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Upload className="h-3.5 w-3.5" />
                )}
                {importing ? "Đang nhập kho..." : "Nhập vào kho"}
              </Button>
            )}

            {step < 3 && (
              <Button
                type="button"
                size="sm"
                onClick={() => setStep((step + 1) as 2 | 3)}
                disabled={!canGoNext}
                className="text-xs font-bold"
              >
                Tiếp tục <ArrowRight className="h-3.5 w-3.5" />
              </Button>
            )}
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
