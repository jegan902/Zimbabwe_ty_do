import { NextRequest } from "next/server";
import { requireApiAdmin } from "@/lib/auth/guards";
import { successResponse } from "@/lib/utils/response";
import { apiRoute } from "@/lib/utils/route";
import { getStockReport } from "@/lib/services/stock.service";

export const GET = apiRoute(async (request: NextRequest) => {
  await requireApiAdmin(request);

  const { searchParams } = new URL(request.url);
  const categoryId = searchParams.get("categoryId")?.trim() || undefined;
  const search = searchParams.get("search")?.trim() || undefined;
  const page = parseInt(searchParams.get("page") || "1", 10);
  const limit = parseInt(searchParams.get("limit") || "20", 10);

  const report = await getStockReport({ categoryId, search, page, limit });

  return successResponse(report);
});
