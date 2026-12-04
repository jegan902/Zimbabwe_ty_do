import { NextRequest } from "next/server";
import { requireApiAdmin } from "@/lib/auth/guards";
import { successResponse } from "@/lib/utils/response";
import { apiRoute } from "@/lib/utils/route";
import { PayloadTooLargeError, ValidationError } from "@/lib/utils/errors";
import {
  MAX_STOCK_FILE_BYTES,
  importStock,
} from "@/lib/services/stock.service";

export const POST = apiRoute(async (request: NextRequest) => {
  const admin = await requireApiAdmin(request);

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    throw new ValidationError("Dữ liệu gửi lên phải là multipart/form-data");
  }

  const file = form.get("file");
  if (!(file instanceof File)) {
    throw new ValidationError("Thiếu file tài khoản");
  }
  if (file.size === 0) {
    throw new ValidationError("File tài khoản đang rỗng");
  }
  if (file.size > MAX_STOCK_FILE_BYTES) {
    throw new PayloadTooLargeError(MAX_STOCK_FILE_BYTES);
  }

  const productId = String(form.get("productId") ?? "").trim();
  if (!productId) throw new ValidationError("Chưa chọn sản phẩm");

  const text = await file.text();

  const result = await importStock({
    productId,
    fileName: file.name || null,
    text,
    importedBy: admin.id,
  });

  return successResponse(
    result,
    `Đã nhập ${result.imported} tài khoản vào kho`,
  );
});
