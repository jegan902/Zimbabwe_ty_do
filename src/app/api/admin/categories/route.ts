import { NextRequest } from "next/server";
import type { Prisma } from "@prisma/client";
import { requireApiAdmin } from "@/lib/auth/guards";
import { prisma } from "@/lib/utils/db";
import { createdResponse, successResponse } from "@/lib/utils/response";
import { apiRoute } from "@/lib/utils/route";
import { ValidationError } from "@/lib/utils/errors";
import { invalidateProductCache } from "@/lib/cache/cache";
import { slugify } from "@/lib/utils/slug";

export const GET = apiRoute(async (request: NextRequest) => {
  await requireApiAdmin(request);

  const categories = await prisma.category.findMany({
    orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
    select: {
      id: true,
      name: true,
      slug: true,
      description: true,
      icon: true,
      image: true,
      sortOrder: true,
      status: true,
      createdAt: true,
      updatedAt: true,
      _count: { select: { products: true, supplierProducts: true } },
    },
  });

  return successResponse({ categories });
});

export const POST = apiRoute(async (request: NextRequest) => {
  await requireApiAdmin(request);

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    throw new ValidationError("Body phải là JSON hợp lệ");
  }

  const { name, description, icon, sortOrder } =
    (body as {
      name?: string;
      description?: string | null;
      icon?: string | null;
      sortOrder?: number | string;
    }) || {};

  if (!name?.trim())
    throw new ValidationError("Tên thể loại không được để trống");

  const baseSlug = slugify(name.trim()) || `the-loai-${Date.now()}`;
  let slug = baseSlug;

  const existingSlug = await prisma.category.findUnique({ where: { slug } });
  if (existingSlug) {
    slug = `${baseSlug}-${Math.floor(Math.random() * 1000)}`;
  }

  const category = await prisma.category.create({
    data: {
      name: name.trim(),
      slug,
      description: description?.trim() || null,
      icon: icon?.trim() || null,
      sortOrder: Number(sortOrder) || 0,
      status: "ACTIVE",
    } satisfies Prisma.CategoryCreateInput,
  });

  await invalidateProductCache();

  return createdResponse(category, "Tạo thể loại thành công");
});
