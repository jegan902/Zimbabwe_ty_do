import { prisma } from "@/lib/utils/db";
import { cacheGet, cacheSet, CACHE_KEYS } from "@/lib/cache/cache";
import {
  PRODUCT_LIST_TTL_SECONDS,
  productListCacheKey,
} from "@/lib/cache/list-key";
import { NotFoundError } from "@/lib/utils/errors";
import { Prisma } from "@prisma/client";

/** Deepest catalog page a client may request (12 products/page → 60k rows). */
export const MAX_CATALOG_PAGE = 5000;

export interface ProductListParams {
  page?: number;
  limit?: number;
  categoryId?: string;
  search?: string;
  minPrice?: number;
  maxPrice?: number;
  sortBy?: "price_asc" | "price_desc" | "newest" | "name";
  status?: "ACTIVE" | "INACTIVE" | "ALL";
  includeHidden?: boolean;
}

export interface GetCategoriesOptions {
  includeEmpty?: boolean;
}

/** Shape of one page of the storefront listing (also what Redis hands back). */
export interface ProductListResult {
  items: Array<{
    id: string;
    name: string;
    slug: string;
    description: string | null;
    image: string | null;
    sellingPrice: string;
    stock: number | null;
    status: string;
    isFeatured: boolean;
    category: { id: string; name: string; slug: string } | null;
    soldCount: number;
  }>;
  total: number;
  page: number;
  limit: number;
  totalPages: number;
}

export async function getCategories(options?: GetCategoriesOptions) {
  const includeEmpty = options?.includeEmpty ?? false;
  const cacheKey = `${CACHE_KEYS.categories}:list:${includeEmpty ? "all" : "non-empty"}`;
  const cached = await cacheGet<
    Array<{
      id: string;
      name: string;
      slug: string;
      icon: string | null;
      description: string | null;
      _count: { products: number };
    }>
  >(cacheKey);
  if (cached) return cached;

  const categories = await prisma.category.findMany({
    where: {
      status: "ACTIVE",
      ...(includeEmpty
        ? {}
        : {
            products: {
              some: {
                status: "ACTIVE",
                isHidden: false,
                OR: [{ stock: null }, { stock: { gt: 0 } }],
              },
            },
          }),
    },
    orderBy: { sortOrder: "asc" },
    select: {
      id: true,
      name: true,
      slug: true,
      icon: true,
      description: true,
      _count: {
        select: {
          products: {
            where: {
              status: "ACTIVE",
              isHidden: false,
              OR: [{ stock: null }, { stock: { gt: 0 } }],
            },
          },
        },
      },
    },
  });

  const filtered = includeEmpty
    ? categories
    : categories.filter((c) => c._count.products > 0);

  await cacheSet(cacheKey, filtered, 60);
  return filtered;
}

/** Units delivered in successful / partially fulfilled orders. */
async function getSoldCounts(
  productIds: string[],
): Promise<Map<string, number>> {
  const map = new Map<string, number>();
  if (productIds.length === 0) return map;

  const rows = await prisma.order.groupBy({
    by: ["productId"],
    where: {
      productId: { in: productIds },
      status: { in: ["SUCCESS", "PARTIALLY_FULFILLED"] },
    },
    _sum: { deliveredQuantity: true },
  });

  for (const row of rows) {
    map.set(row.productId, row._sum.deliveredQuantity ?? 0);
  }
  return map;
}

export async function getProducts(params: ProductListParams = {}) {
  // A caller-supplied page becomes an OFFSET; without a ceiling `?page=99999999`
  // is a cheap way to make Postgres scan the whole table.
  const requestedPage = Math.trunc(params.page || 1);
  const page = Math.min(
    MAX_CATALOG_PAGE,
    Number.isFinite(requestedPage) ? Math.max(1, requestedPage) : 1,
  );
  const limit = Math.min(100, Math.max(1, params.limit || 12));
  const skip = (page - 1) * limit;

  // Served from Redis for the first page only (see `productListCacheKey`).
  // Any product, category or supplier-sync write flushes the whole prefix, so
  // the TTL is a backstop, not the main invalidation path.
  const cacheKey = productListCacheKey({
    page,
    limit,
    categoryId: params.categoryId,
    search: params.search,
    minPrice: params.minPrice,
    maxPrice: params.maxPrice,
    sortBy: params.sortBy,
    status: params.status,
    includeHidden: params.includeHidden,
  });
  if (cacheKey) {
    const cached = await cacheGet<ProductListResult>(cacheKey);
    if (cached) return cached;
  }

  const where: Prisma.ProductWhereInput = {};
  const andFilters: Prisma.ProductWhereInput[] = [];

  if (!params.includeHidden) {
    where.isHidden = false;
    // Hide explicit out-of-stock. null stock = unknown → still show.
    andFilters.push({ OR: [{ stock: null }, { stock: { gt: 0 } }] });
    // A paused category pauses everything inside it: the storefront must not
    // sell a product the admin has taken off the shelves by grouping.
    andFilters.push({
      OR: [{ categoryId: null }, { category: { status: "ACTIVE" } }],
    });
  }

  if (params.status && params.status !== "ALL") {
    where.status = params.status;
  } else if (!params.status) {
    where.status = "ACTIVE";
  }

  if (params.categoryId) {
    where.categoryId = params.categoryId;
  }

  if (params.search) {
    andFilters.push({
      OR: [
        { name: { contains: params.search, mode: "insensitive" } },
        { description: { contains: params.search, mode: "insensitive" } },
      ],
    });
  }

  if (andFilters.length > 0) {
    where.AND = andFilters;
  }

  if (params.minPrice !== undefined || params.maxPrice !== undefined) {
    where.sellingPrice = {};
    if (params.minPrice !== undefined) {
      where.sellingPrice.gte = new Prisma.Decimal(params.minPrice);
    }
    if (params.maxPrice !== undefined) {
      where.sellingPrice.lte = new Prisma.Decimal(params.maxPrice);
    }
  }

  let orderBy: Prisma.ProductOrderByWithRelationInput = { sortOrder: "asc" };
  if (params.sortBy === "price_asc") {
    orderBy = { sellingPrice: "asc" };
  } else if (params.sortBy === "price_desc") {
    orderBy = { sellingPrice: "desc" };
  } else if (params.sortBy === "newest") {
    orderBy = { createdAt: "desc" };
  } else if (params.sortBy === "name") {
    orderBy = { name: "asc" };
  }

  const [items, total] = await Promise.all([
    prisma.product.findMany({
      where,
      skip,
      take: limit,
      orderBy,
      select: {
        id: true,
        name: true,
        slug: true,
        description: true,
        image: true,
        sellingPrice: true,
        stock: true,
        status: true,
        isFeatured: true,
        category: {
          select: {
            id: true,
            name: true,
            slug: true,
          },
        },
      },
    }),
    prisma.product.count({ where }),
  ]);

  const soldCounts = await getSoldCounts(items.map((p) => p.id));

  const result: ProductListResult = {
    items: items.map((p) => ({
      ...p,
      sellingPrice: p.sellingPrice.toString(),
      soldCount: soldCounts.get(p.id) ?? 0,
    })),
    total,
    page,
    limit,
    totalPages: Math.ceil(total / limit),
  };

  if (cacheKey) {
    await cacheSet(cacheKey, result, PRODUCT_LIST_TTL_SECONDS);
  }

  return result;
}

export async function getProductBySlug(slug: string) {
  const cacheKey = `${CACHE_KEYS.productDetail}slug:${slug}`;
  const cached = await cacheGet<Record<string, unknown>>(cacheKey);
  if (cached) return cached;

  const product = await prisma.product.findUnique({
    where: { slug },
    include: {
      category: {
        select: { id: true, name: true, slug: true, status: true },
      },
      mappings: {
        where: { isActive: true },
        include: {
          supplierProduct: {
            include: {
              supplier: {
                select: { id: true, name: true, status: true },
              },
            },
          },
        },
      },
    },
  });

  if (!product) throw new NotFoundError("Sản phẩm");
  if (product.status !== "ACTIVE" || product.isHidden) {
    throw new NotFoundError("Sản phẩm");
  }
  if (product.category && product.category.status !== "ACTIVE") {
    throw new NotFoundError("Sản phẩm");
  }
  if (product.stock !== null && product.stock <= 0) {
    throw new NotFoundError("Sản phẩm");
  }

  // Determine availability
  const hasActiveSource = product.mappings.some(
    (m: any) =>
      m.supplierProduct?.supplier?.status === "ACTIVE" &&
      !m.supplierProduct?.isStale &&
      (m.supplierProduct?.stock === null || m.supplierProduct?.stock > 0),
  );

  const soldCounts = await getSoldCounts([product.id]);

  const formatted = {
    id: product.id,
    name: product.name,
    slug: product.slug,
    description: product.description,
    image: product.image,
    gallery: product.gallery ? JSON.parse(product.gallery) : [],
    sellingPrice: product.sellingPrice.toString(),
    stock: product.stock,
    soldCount: soldCounts.get(product.id) ?? 0,
    status: product.status,
    isAvailable: hasActiveSource && product.status === "ACTIVE",
    // `status` only gates visibility above; the payload keeps the old shape.
    category: product.category
      ? {
          id: product.category.id,
          name: product.category.name,
          slug: product.category.slug,
        }
      : null,
    createdAt: product.createdAt,
    updatedAt: product.updatedAt,
  };

  await cacheSet(cacheKey, formatted, 60);
  return formatted;
}

export async function getProductById(id: string) {
  const product = await prisma.product.findUnique({
    where: { id },
    include: {
      category: true,
      mappings: {
        include: {
          supplierProduct: {
            include: {
              supplier: true,
            },
          },
        },
      },
      priceHistories: {
        orderBy: { recordedAt: "desc" },
        take: 10,
      },
    },
  });

  if (!product) throw new NotFoundError("Sản phẩm");

  return {
    ...product,
    supplierCost: product.supplierCost.toString(),
    sellingPrice: product.sellingPrice.toString(),
    profitValue: product.profitValue.toString(),
    priceHistories: product.priceHistories.map((h: any) => ({
      ...h,
      supplierCost: h.supplierCost.toString(),
      sellingPrice: h.sellingPrice.toString(),
      profitAmount: h.profitAmount.toString(),
    })),
  };
}
