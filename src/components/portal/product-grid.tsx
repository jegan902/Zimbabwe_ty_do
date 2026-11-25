"use client";

import { useState } from "react";
import Link from "next/link";
import { BuyModal } from "@/components/portal/buy-modal";
import {
  ShoppingCart,
  Eye,
  Tag,
  Package,
  ShoppingBag,
  Layers,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import {
  DEFAULT_PRODUCT_IMAGE,
  getProductImageUrl,
} from "@/lib/utils/product-image";

export interface ProductItem {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  image: string | null;
  sellingPrice: string;
  stock: number | null;
  soldCount?: number;
  status: string;
  isFeatured: boolean;
  category: {
    id: string;
    name: string;
    slug: string;
  } | null;
}

export type CatalogView = "grid" | "list";

function formatStock(stock: number | null): string {
  if (stock === null) return "Liên hệ";
  return stock.toLocaleString("vi-VN");
}

interface ProductGroup {
  key: string;
  name: string;
  items: ProductItem[];
}

/**
 * Row mode is dense enough to read as a table, so it is split per category.
 *
 * Bucketing is done by key, not by looking at the neighbour: with
 * `sortBy=price_asc` the categories interleave, and an adjacency check would
 * print the same heading several times. Order inside a group keeps the sort
 * the server applied.
 */
function groupProductsByCategory(products: ProductItem[]): ProductGroup[] {
  const groups = new Map<string, ProductGroup>();

  for (const product of products) {
    const key = product.category?.id ?? "__uncategorized";
    const existing = groups.get(key);
    if (existing) {
      existing.items.push(product);
      continue;
    }
    groups.set(key, {
      key,
      name: product.category?.name ?? "Chưa phân loại",
      items: [product],
    });
  }

  return Array.from(groups.values());
}

function ProductRow({
  product,
  onBuy,
}: {
  product: ProductItem;
  onBuy: (product: ProductItem) => void;
}) {
  const price = Number(product.sellingPrice);
  const isActive = product.status === "ACTIVE";

  return (
    <div className="flex flex-col gap-3 bg-card px-4 py-3.5 transition-colors hover:bg-muted/40 sm:flex-row sm:items-center">
      <div className="flex min-w-0 flex-1 flex-col gap-1.5">
        <Link href={`/products/${product.slug}`} className="group/link block">
          <h3 className="line-clamp-1 text-sm font-bold leading-snug transition-colors group-hover/link:text-primary sm:text-base">
            {product.name}
          </h3>
        </Link>

        <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
          <Badge className="h-5 gap-1 rounded-md bg-violet-600 text-[10px] font-bold text-white">
            Kho hàng: {formatStock(product.stock)}
          </Badge>
          <Badge className="h-5 gap-1 rounded-md bg-teal-600 text-[10px] font-bold text-white">
            Đã bán: {(product.soldCount ?? 0).toLocaleString("vi-VN")}
          </Badge>
          <Badge
            variant={isActive ? "outline" : "destructive"}
            className="h-5 rounded-md text-[10px]"
          >
            {isActive ? "Sẵn hàng" : "Hết hàng"}
          </Badge>
        </div>
      </div>

      <div className="flex items-stretch gap-2 sm:w-56 sm:shrink-0 sm:flex-col">
        <div className="flex flex-1 flex-col items-center justify-center rounded-lg border border-primary/25 bg-primary/5 px-3 py-1.5">
          <span className="text-[10px] text-muted-foreground">Giá bán</span>
          <span
            className={cn(
              "text-base font-black tabular-nums",
              isActive ? "text-primary" : "text-muted-foreground line-through",
            )}
          >
            {price.toLocaleString("vi-VN")}đ
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          <Button variant="outline" size="sm" asChild className="h-9 px-2.5">
            <Link href={`/products/${product.slug}`} title="Xem chi tiết">
              <Eye className="h-3.5 w-3.5" />
            </Link>
          </Button>
          <Button
            size="sm"
            onClick={() => onBuy(product)}
            disabled={!isActive}
            className="h-9 flex-1 gap-1 text-xs font-bold"
          >
            <ShoppingCart className="h-3.5 w-3.5" /> Mua ngay
          </Button>
        </div>
      </div>
    </div>
  );
}

export function ProductGrid({
  initialProducts,
  view = "grid",
}: {
  initialProducts: ProductItem[];
  view?: CatalogView;
}) {
  const [selectedProduct, setSelectedProduct] = useState<ProductItem | null>(
    null,
  );
  const [modalOpen, setModalOpen] = useState(false);

  const handleOpenBuy = (product: ProductItem) => {
    setSelectedProduct(product);
    setModalOpen(true);
  };

  if (!initialProducts || initialProducts.length === 0) {
    return (
      <div className="rounded-2xl border border-dashed p-12 text-center text-muted-foreground">
        <Tag className="mx-auto h-12 w-12 stroke-[1.5] text-muted-foreground/60 mb-3" />
        <h3 className="text-base font-semibold text-foreground">
          Chưa có sản phẩm nào
        </h3>
        <p className="text-xs text-muted-foreground mt-1">
          Catalog đang trống. Admin hãy đồng bộ nhà cung cấp (hoặc chạy{" "}
          <code className="rounded bg-muted px-1">npm run db:sync</code>) rồi
          tải lại trang.
        </p>
      </div>
    );
  }

  if (view === "list") {
    // Dense rows read better split per category instead of one long flat list
    // that mixes every kind of account. Each group keeps the active sort.
    const groups = groupProductsByCategory(initialProducts);

    return (
      <>
        <div className="flex flex-col gap-6">
          {groups.map((group) => (
            <section
              key={group.key}
              className="overflow-hidden rounded-xl border bg-card shadow-sm"
            >
              <header className="flex items-center justify-between gap-3 border-b bg-muted/40 px-4 py-2.5">
                <div className="flex min-w-0 items-center gap-2">
                  <Layers className="h-3.5 w-3.5 shrink-0 text-primary" />
                  <h2 className="truncate text-xs font-bold uppercase tracking-wide text-foreground">
                    {group.name}
                  </h2>
                </div>
                <Badge
                  variant="outline"
                  className="h-5 shrink-0 rounded-md font-mono text-[10px]"
                >
                  {group.items.length} sản phẩm
                </Badge>
              </header>

              <div className="divide-y">
                {group.items.map((product) => (
                  <ProductRow
                    key={product.id}
                    product={product}
                    onBuy={handleOpenBuy}
                  />
                ))}
              </div>
            </section>
          ))}
        </div>

        <BuyModal
          product={selectedProduct}
          isOpen={modalOpen}
          onClose={() => setModalOpen(false)}
        />
      </>
    );
  }

  return (
    <>
      <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-6">
        {initialProducts.map((p) => {
          const price = Number(p.sellingPrice);

          return (
            <div
              key={p.id}
              className="group relative flex flex-col rounded-xl border bg-card text-card-foreground shadow-sm hover:shadow-md transition-all overflow-hidden"
            >
              <div className="aspect-[4/3] w-full bg-muted/40 relative overflow-hidden flex items-center justify-center">
                <img
                  src={getProductImageUrl(p.image)}
                  alt={p.name}
                  onError={(e) => {
                    e.currentTarget.src = DEFAULT_PRODUCT_IMAGE;
                  }}
                  className="h-full w-full object-cover group-hover:scale-105 transition-transform duration-300"
                />
                {p.category && (
                  <Badge
                    variant="secondary"
                    className="absolute top-3 left-3 max-w-[calc(100%-6rem)] justify-start bg-background/80 text-[10px] font-medium backdrop-blur"
                    title={p.category.name}
                  >
                    {/* Badge is inline-flex, so the ellipsis has to live on the text itself. */}
                    <span className="truncate">{p.category.name}</span>
                  </Badge>
                )}
                <Badge
                  variant={p.status === "ACTIVE" ? "default" : "destructive"}
                  className="absolute top-3 right-3 text-[10px]"
                >
                  {p.status === "ACTIVE" ? "Sẵn hàng" : "Hết hàng"}
                </Badge>
              </div>

              <div className="flex flex-col flex-1 p-4">
                <Link
                  href={`/products/${p.slug}`}
                  className="hover:text-primary transition-colors"
                >
                  <h3 className="font-semibold text-sm line-clamp-2 min-h-[2.5rem]">
                    {p.name}
                  </h3>
                </Link>

                <p className="text-xs text-muted-foreground line-clamp-2 mt-1 mb-3 flex-1">
                  {p.description ||
                    "Tài khoản số bàn giao tự động chất lượng cao"}
                </p>

                <div className="mb-3 flex items-center gap-3 text-[11px] text-muted-foreground">
                  <span
                    className="inline-flex items-center gap-1"
                    title="Tồn kho"
                  >
                    <Package className="h-3.5 w-3.5" />
                    Còn:{" "}
                    <span className="font-semibold text-foreground">
                      {formatStock(p.stock)}
                    </span>
                  </span>
                  <span
                    className="inline-flex items-center gap-1"
                    title="Đã bán"
                  >
                    <ShoppingBag className="h-3.5 w-3.5" />
                    Đã bán:{" "}
                    <span className="font-semibold text-foreground">
                      {(p.soldCount ?? 0).toLocaleString("vi-VN")}
                    </span>
                  </span>
                </div>

                <div className="border-t pt-3 flex items-center justify-between mt-auto">
                  <div>
                    <span className="text-[10px] text-muted-foreground block">
                      Giá bán
                    </span>
                    <span className="font-black text-base text-primary">
                      {price.toLocaleString("vi-VN")}đ
                    </span>
                  </div>

                  <div className="flex items-center gap-1.5">
                    <Button
                      variant="outline"
                      size="sm"
                      asChild
                      className="h-8 px-2.5"
                    >
                      <Link href={`/products/${p.slug}`}>
                        <Eye className="h-3.5 w-3.5" />
                      </Link>
                    </Button>
                    <Button
                      size="sm"
                      onClick={() => handleOpenBuy(p)}
                      disabled={p.status !== "ACTIVE"}
                      className="h-8 gap-1 px-3 font-semibold text-xs"
                    >
                      <ShoppingCart className="h-3.5 w-3.5" /> Mua ngay
                    </Button>
                  </div>
                </div>
              </div>
            </div>
          );
        })}
      </div>

      <BuyModal
        product={selectedProduct}
        isOpen={modalOpen}
        onClose={() => setModalOpen(false)}
      />
    </>
  );
}
