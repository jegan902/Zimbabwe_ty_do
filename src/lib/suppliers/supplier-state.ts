import type { SupplierStatus } from "@prisma/client";

/**
 * "Khoá nhà cung cấp" (`SUSPENDED`) is stronger than "Ngừng bán" (`INACTIVE`).
 *
 * A locked supplier leaves the pipeline completely: its products stop selling,
 * scheduled and manual syncs are refused, and only an admin unlocking it — with
 * an explicit "đặt lại / giữ nguyên" choice — lets supplier data back in.
 */
export function isSupplierLocked(
  status: SupplierStatus | string | null | undefined,
): boolean {
  return status === "SUSPENDED";
}

/** Shown to admins wherever a locked supplier blocks a product from selling. */
export const SUPPLIER_LOCKED_NOTICE =
  "Nhà cung cấp đang bị khoá — vui lòng mở khoá nhà cung cấp";

/** Same idea for the lighter state: the supplier paused selling but is not locked. */
export const SUPPLIER_STOPPED_NOTICE =
  "Nhà cung cấp đang ngừng bán — vui lòng mở bán lại nhà cung cấp";

/** Câu chung cho thao tác hàng loạt, nơi danh sách có thể lẫn cả hai mức. */
export const SUPPLIER_BLOCKED_NOTICE =
  "Nhà cung cấp đang ngừng bán hoặc bị khoá — vui lòng mở lại nhà cung cấp";

/**
 * Mức chặn bán mà một nhà cung cấp đang áp lên sản phẩm của nó.
 *
 * Cả hai mức đều khiến sản phẩm không bán được; chúng khác nhau ở việc nhà
 * cung cấp có còn được đồng bộ không và khi mở lại có hỏi "đặt lại / giữ
 * nguyên" hay không. Với sản phẩm thì câu trả lời luôn là "vui lòng mở lại
 * nhà cung cấp", chỉ khác cách gọi: khoá hay ngừng bán.
 */
export type SupplierBlock = "LOCKED" | "STOPPED";

export function supplierBlockLevel(
  status: SupplierStatus | string | null | undefined,
): SupplierBlock | null {
  if (isSupplierLocked(status)) return "LOCKED";
  if (status !== "ACTIVE") return "STOPPED";
  return null;
}

/** Câu hướng dẫn tương ứng với mức chặn, để admin biết bấm nút nào. */
export function supplierBlockNotice(level: SupplierBlock): string {
  return level === "LOCKED"
    ? SUPPLIER_LOCKED_NOTICE
    : SUPPLIER_STOPPED_NOTICE;
}

/**
 * Gộp nhiều nguồn của cùng một sản phẩm thành một mức chặn duy nhất.
 *
 * Còn một nguồn ACTIVE là sản phẩm vẫn bán được, nên không chặn. Chỉ khi mọi
 * nguồn đều dừng mới trả về mức chặn, và "khoá" thắng "ngừng bán" về độ
 * nghiêm trọng để câu thông báo chỉ đúng nút cần bấm.
 */
export function combineSupplierBlocks(
  statuses: (SupplierStatus | string | null | undefined)[],
): SupplierBlock | null {
  if (statuses.length === 0) return null;
  const levels = statuses.map(supplierBlockLevel);
  if (levels.some((level) => level === null)) return null;
  return levels.every((level) => level === "LOCKED") ? "LOCKED" : "STOPPED";
}
