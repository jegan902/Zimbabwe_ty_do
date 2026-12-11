import { NextRequest } from "next/server";
import { requireApiAdmin } from "@/lib/auth/guards";
import { prisma } from "@/lib/utils/db";
import { successResponse } from "@/lib/utils/response";
import { apiRouteWithParams } from "@/lib/utils/route";
import {
  ConflictError,
  NotFoundError,
  ValidationError,
} from "@/lib/utils/errors";
import {
  CACHE_KEYS,
  cacheDeletePrefix,
  invalidateProductCache,
} from "@/lib/cache/cache";
import { slugify } from "@/lib/utils/slug";

export const PATCH = apiRouteWithParams<{ id: string }>(
  async (request: NextRequest, { params }) => {
    await requireApiAdmin(request);
    const { id } = await params;

    const existing = await prisma.category.findUnique({ where: { id } });
    if (!existing) throw new NotFoundError("Thể loại");

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      throw new ValidationError("Body phải là JSON hợp lệ");
    }

    const { name, description, icon, sortOrder, status } =
      (body as {
        name?: string;
        description?: string | null;
        icon?: string | null;
        sortOrder?: number | string;
        status?: string;
      }) || {};

    const data: Record<string, unknown> = {};
    if (name !== undefined) {
      if (!name.trim())
        throw new ValidationError("Tên thể loại không được để trống");
      data.name = name.trim();
      const baseSlug = slugify(name.trim());
      if (baseSlug && baseSlug !== existing.slug) {
        const clash = await prisma.category.findUnique({
          where: { slug: baseSlug },
          select: { id: true },
        });
        if (!clash) data.slug = baseSlug;
      }
    }
    if (description !== undefined)
      data.description = description?.trim() || null;
    if (icon !== undefined) data.icon = icon?.trim() || null;
    if (sortOrder !== undefined) data.sortOrder = Number(sortOrder) || 0;
    if (status !== undefined)
      data.status = status === "INACTIVE" ? "INACTIVE" : "ACTIVE";

    const updated = await prisma.category.update({ where: { id }, data });
    await invalidateProductCache();
    // Pausing a category now hides its products, and product detail pages cache
    // their own payload for 60s; drop those too so the shelf clears immediately.
    if (data.status !== undefined) {
      await cacheDeletePrefix(CACHE_KEYS.productDetail);
    }

    return successResponse(updated, "Cập nhật thể loại thành công");
  },
);

export const DELETE = apiRouteWithParams<{ id: string }>(
  async (request: NextRequest, { params }) => {
    await requireApiAdmin(request);
    const { id } = await params;

    const category = await prisma.category.findUnique({
      where: { id },
      include: {
        _count: { select: { products: true, supplierProducts: true } },
      },
    });
    if (!category) throw new NotFoundError("Thể loại");

    if (category._count.products > 0 || category._count.supplierProducts > 0) {
      throw new ConflictError(
        "Thể loại đang được sản phẩm sử dụng, hãy chuyển sang TẠM NGỪNG thay vì xoá",
      );
    }

    await prisma.category.delete({ where: { id } });
    await invalidateProductCache();

    return successResponse({ id }, "Đã xoá thể loại");
  },
);
