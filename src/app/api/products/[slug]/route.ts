import { NextRequest } from "next/server";
import { apiRouteWithParams } from "@/lib/utils/route";
import { successResponse } from "@/lib/utils/response";
import { getRequestMeta } from "@/lib/utils/request";
import { consumeRateLimitSoft } from "@/lib/security/rate-limit";
import { getProductBySlug } from "@/lib/services/catalog.service";

export const GET = apiRouteWithParams<{ slug: string }>(
  async (request: NextRequest, { params }) => {
    // Same ceiling as the list endpoint. The payload is Redis-cached for 60s, so this
    // only stops a scraper from turning one product page into unlimited work.
    await consumeRateLimitSoft(
      "catalog-product-detail",
      getRequestMeta(request).ipAddress,
      120,
      60,
    );

    const { slug } = await params;
    const product = await getProductBySlug(slug);
    return successResponse(product);
  },
);
