import { NextRequest, NextResponse } from "next/server";
import { ZodError } from "zod";
import logger from "./logger";
import { AppError, InternalServerError } from "./errors";
import { errorResponse } from "./response";
import { assertBodySize, bodyLimitForPath } from "./body";
import { assertTrustedOrigin } from "@/lib/security/csrf";
import { recordAdminMutation } from "@/lib/services/audit.service";
import { recordSecurityDenial } from "@/lib/services/security-alert.service";
import { Prisma } from "@prisma/client";

type RouteHandler = (
  request: NextRequest,
  context?: unknown,
) => Promise<NextResponse>;

/**
 * Wraps a route handler so every failure returns the same JSON error shape.
 * Unexpected errors are logged server-side and returned as a generic 500 without details.
 *
 * Every wrapped mutation also gets the cross-site origin gate, the body-size ceiling,
 * an audit row (admin routes) and denial-spike accounting (401/403/429).
 */
export function apiRoute(
  handler: (request: NextRequest) => Promise<NextResponse>,
): RouteHandler {
  return async (request: NextRequest) => {
    try {
      assertTrustedOrigin(request);
      assertBodySize(request, bodyLimitForPath(request.nextUrl.pathname));

      const response = await handler(request);
      await recordAdminMutation(request, response.status);
      return response;
    } catch (error) {
      trackDenial(request, error);
      return toErrorResponse(error);
    }
  };
}

/**
 * Same as `apiRoute` but keeps Next.js's second argument (dynamic route params).
 * Next 16 passes params as a Promise that must be awaited by the handler.
 */
export function apiRouteWithParams<TParams extends Record<string, string>>(
  handler: (
    request: NextRequest,
    context: { params: Promise<TParams> },
  ) => Promise<NextResponse>,
) {
  return async (
    request: NextRequest,
    context: { params: Promise<TParams> },
  ) => {
    try {
      assertTrustedOrigin(request);
      assertBodySize(request, bodyLimitForPath(request.nextUrl.pathname));

      const response = await handler(request, context);
      await recordAdminMutation(request, response.status);
      return response;
    } catch (error) {
      trackDenial(request, error);
      return toErrorResponse(error);
    }
  };
}

/**
 * Feeds the denial counter behind the security alerts. Fire-and-forget: an alert
 * must never delay or fail the response the caller is waiting for.
 */
function trackDenial(request: NextRequest, error: unknown): void {
  if (!(error instanceof AppError)) return;
  const { statusCode, code } = error;
  if (statusCode !== 401 && statusCode !== 403 && statusCode !== 429) return;
  void recordSecurityDenial(request, statusCode, code);
}

function toErrorResponse(error: unknown): NextResponse {
  if (error instanceof ZodError) {
    const details = error.issues.map((issue) => ({
      field: issue.path.join("."),
      message: issue.message,
    }));
    logger.warn({ details }, "Validation error in API route");
    return errorResponse(
      new AppError(422, "VALIDATION_ERROR", "Dữ liệu không hợp lệ", details),
      422,
    );
  }

  if (error instanceof AppError) {
    return errorResponse(error, error.statusCode);
  }

  // The database is saturated or unreachable. These are "try again in a moment"
  // conditions, not bugs: answering 503 keeps the client from retrying inside a
  // 500 loop and tells the platform the instance is unhealthy.
  if (error instanceof Prisma.PrismaClientInitializationError) {
    logger.error({ err: error }, "Database unavailable");
    return errorResponse(
      new AppError(
        503,
        "DATABASE_UNAVAILABLE",
        "Hệ thống đang bận, vui lòng thử lại sau ít giây",
      ),
      503,
    );
  }

  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    if (error.code === "P2002") {
      const target = Array.isArray(error.meta?.target)
        ? (error.meta?.target as string[]).join(", ")
        : "giá trị";
      return errorResponse(
        new AppError(409, "DUPLICATE", `Dữ liệu đã tồn tại (${target})`),
        409,
      );
    }
    if (error.code === "P2025") {
      return errorResponse(
        new AppError(404, "NOT_FOUND", "Không tìm thấy dữ liệu"),
        404,
      );
    }
    if (error.code === "P2003") {
      return errorResponse(
        new AppError(409, "CONSTRAINT", "Dữ liệu liên quan không tồn tại"),
        409,
      );
    }
    // P2024 = pool exhausted, P2028 = transaction expired / closed early,
    // P2034 = write conflict or deadlock. All three mean "too much at once".
    if (["P2024", "P2028", "P2034"].includes(error.code)) {
      logger.warn({ err: error }, "Database contention error");
      return errorResponse(
        new AppError(
          503,
          "DATABASE_BUSY",
          "Hệ thống đang xử lý nhiều yêu cầu, vui lòng thử lại sau ít giây",
        ),
        503,
      );
    }
    if (["P1000", "P1001", "P1002", "P1008", "P1017"].includes(error.code)) {
      logger.error({ err: error }, "Cannot reach database");
      return errorResponse(
        new AppError(
          503,
          "DATABASE_UNAVAILABLE",
          "Hệ thống đang bận, vui lòng thử lại sau ít giây",
        ),
        503,
      );
    }
  }

  logger.error({ err: error }, "Unhandled error in API route");
  return errorResponse(new InternalServerError(), 500);
}
