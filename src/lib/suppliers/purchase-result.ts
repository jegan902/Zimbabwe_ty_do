import type { PurchaseOutcome } from "./supplier.interface";
import {
  asRecord,
  describeShape,
  findArray,
  getField,
  pickString,
} from "./parse";

/**
 * Purchase-response classification.
 *
 * This is the single most safety-critical pure function in the supplier layer:
 * it decides whether money was actually spent. It is deliberately separated
 * from the adapter so the rules are auditable and unit-testable without any
 * network access.
 *
 * Guiding rule: a success is only declared when the supplier returned both an
 * order id AND at least one delivered credential. Anything ambiguous becomes
 * UNKNOWN, which forces reconciliation instead of an automatic retry or refund.
 */

export function looksLikeHtml(text: string): boolean {
  const head = text.trimStart().slice(0, 200).toLowerCase();
  return (
    head.startsWith("<!doctype") ||
    head.startsWith("<html") ||
    head.startsWith("<?php")
  );
}

/**
 * The only sentence a customer may read when the supplier delivered nothing.
 * Wording is per-provider (and sometimes unaccented), so the real reason lives
 * in the error code and in `errorDetails`; the buyer gets something actionable.
 */
export const CUSTOMER_OUT_OF_STOCK_MESSAGE = "Sản phẩm này đã hết hàng";

export type RejectionReason = "OUT_OF_STOCK" | "SUPPLIER_INSUFFICIENT_BALANCE";

// Matched against `normalise()`d text, hence no diacritics here.
const STOCK_HINTS = [
  "het hang",
  "out of stock",
  "out_of_stock",
  "sold out",
  "khong du so luong",
  "khong du hang",
];

// “Our account at the supplier is empty”, not “the customer is short of money”.
const BALANCE_HINTS = [
  "so du",
  "balance",
  "insufficient",
  "not enough",
  "het tien",
  "khong du tien",
];

function normalise(text: string): string {
  return text
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d");
}

/**
 * Recognises supplier refusals that mean “cannot deliver right now”. Anything
 * else (bad API key, wrong parameters, coupon) stays as the supplier said it.
 */
export function classifyRejection(
  message: string | null | undefined,
): RejectionReason | null {
  if (!message) return null;
  const text = normalise(message);
  // Stock first: “not enough stock” also contains a balance hint.
  if (STOCK_HINTS.some((hint) => text.includes(hint))) return "OUT_OF_STOCK";
  if (BALANCE_HINTS.some((hint) => text.includes(hint))) {
    return "SUPPLIER_INSUFFICIENT_BALANCE";
  }
  return null;
}

/** `{ errorCode, customerMessage }` for a rejection the buyer should not read raw. */
function describeRejection(
  message: string,
): { errorCode: RejectionReason; customerMessage: string } | null {
  const reason = classifyRejection(message);
  if (!reason) return null;
  return { errorCode: reason, customerMessage: CUSTOMER_OUT_OF_STOCK_MESSAGE };
}

function decode(text: string): { json: unknown; isJson: boolean } {
  const trimmed = text.trim();
  if (!trimmed) return { json: null, isJson: false };
  try {
    return { json: JSON.parse(trimmed), isJson: true };
  } catch {
    return { json: null, isJson: false };
  }
}

function extractCredentials(payload: unknown): string[] {
  const array = findArray(payload, ["data", "accounts", "account", "items"]);
  if (!array) return [];

  return array
    .map((entry) => {
      if (typeof entry === "string") return entry.trim();
      const record = asRecord(entry);
      if (!record) return "";
      // Join only the primitive strings the supplier actually sent. No field
      // names are assumed, so an unexpected shape still yields usable text.
      return Object.values(record)
        .filter((value) => typeof value === "string")
        .join("|")
        .trim();
    })
    .filter((value) => value.length > 0);
}

export function classifyPurchaseResponse(
  status: number,
  text: string,
  expectedQuantity: number,
): PurchaseOutcome {
  // Definitive client-side rejections: no order can have been created.
  if (status === 400 || status === 401 || status === 403 || status === 422) {
    const { json, isJson } = decode(text);
    let message =
      status === 401
        ? "Nhà cung cấp từ chối API key"
        : "Nhà cung cấp từ chối yêu cầu mua hàng";

    if (isJson && json && typeof json === "object") {
      const explicitMsg = pickString(asRecord(json), [
        "msg",
        "message",
        "error",
        "reason",
        "description",
      ]);
      if (explicitMsg) {
        message = explicitMsg;
      }
    }

    const rejection = describeRejection(message);

    return {
      status: "FAILED",
      errorCode: rejection?.errorCode ?? `SUPPLIER_HTTP_${status}`,
      message,
      customerMessage: rejection?.customerMessage,
      definitive: true,
      raw: { status, text: text.slice(0, 500) },
    };
  }

  if (status === 429) {
    return {
      status: "FAILED",
      errorCode: "SUPPLIER_RATE_LIMITED",
      message: "Nhà cung cấp giới hạn tần suất, vui lòng thử lại sau",
      definitive: true,
      raw: { status },
    };
  }

  // A 5xx can be raised after the order row was already written upstream.
  if (status >= 500) {
    return {
      status: "UNKNOWN",
      errorCode: `SUPPLIER_HTTP_${status}`,
      message: "Nhà cung cấp gặp lỗi máy chủ trong khi xử lý giao dịch",
      raw: { status },
    };
  }

  if (status < 200 || status >= 300) {
    return {
      status: "UNKNOWN",
      errorCode: `SUPPLIER_HTTP_${status}`,
      message: "Phản hồi không xác định từ nhà cung cấp",
      raw: { status },
    };
  }

  const { json, isJson } = decode(text);

  if (!isJson) {
    return {
      status: "UNKNOWN",
      errorCode: "SUPPLIER_NON_JSON_RESPONSE",
      message: "Nhà cung cấp trả về dữ liệu không phải JSON",
      raw: { status, shape: looksLikeHtml(text) ? "html" : "text" },
    };
  }

  const record = asRecord(json);
  if (!record) {
    return {
      status: "UNKNOWN",
      errorCode: "SUPPLIER_MALFORMED_RESPONSE",
      message: "Không đọc được phản hồi của nhà cung cấp",
      raw: { status, shape: describeShape(json) },
    };
  }

  const rawStatus = pickString(record, ["status", "success", "code", "error"]);
  const message =
    pickString(record, ["msg", "message", "error", "error_message"]) ??
    undefined;
  const statusText = (rawStatus ?? "").toLowerCase();

  const explicitFailure =
    ["error", "failed", "fail", "false", "0"].includes(statusText) ||
    getField(record, ["success"]) === false;

  const supplierOrderId =
    pickString(record, [
      "trans_id",
      "transId",
      "transaction_id",
      "order_id",
      "orderId",
    ]) ?? null;

  if (explicitFailure) {
    const rejectionMessage = message ?? "Nhà cung cấp báo giao dịch thất bại";
    const rejection = describeRejection(rejectionMessage);

    return {
      status: "FAILED",
      errorCode: rejection?.errorCode ?? "SUPPLIER_REJECTED",
      message: rejectionMessage,
      customerMessage: rejection?.customerMessage,
      definitive: true,
      raw: { status: rawStatus, hasOrderId: Boolean(supplierOrderId) },
    };
  }

  if (!supplierOrderId) {
    return {
      status: "UNKNOWN",
      errorCode: "SUPPLIER_MISSING_ORDER_ID",
      message: message ?? "Phản hồi thiếu mã giao dịch của nhà cung cấp",
      raw: { shape: describeShape(json), status: rawStatus },
    };
  }

  const credentials = extractCredentials(json);

  if (credentials.length === 0) {
    return {
      status: "UNKNOWN",
      errorCode: "SUPPLIER_MISSING_CREDENTIALS",
      message: message ?? "Nhà cung cấp không trả về tài khoản đã giao",
      raw: { shape: describeShape(json), hasOrderId: true },
    };
  }

  // Short delivery is still a SUCCESS: the order service compares the delivered
  // count against the requested quantity and decides on partial fulfilment.
  return {
    status: "SUCCESS",
    supplierOrderId,
    credentials,
    message: message ?? undefined,
    raw: {
      status: rawStatus,
      delivered: credentials.length,
      expected: expectedQuantity,
    },
  };
}
