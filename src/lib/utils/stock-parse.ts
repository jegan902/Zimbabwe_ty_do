/**
 * Pure parsing of an uploaded account file. Kept free of Prisma/env imports so
 * it can be unit tested; `stock.service` re-exports these for the API routes.
 */

export const MAX_STOCK_LINES = 20_000;
export const MAX_STOCK_LINE_LENGTH = 500;

export interface ParsedStockLine {
  lineNumber: number;
  raw: string;
  /** Non-blocking problem (e.g. no separator) surfaced to the admin. */
  warning: string | null;
}

export interface ParsedStockFile {
  /** Non-empty rows, valid or not. */
  total: number;
  lines: ParsedStockLine[];
  invalid: Array<{ lineNumber: number; reason: string }>;
}

export function parseStockFile(text: string): ParsedStockFile {
  const normalized = text.replace(/^\uFEFF/, "");
  const rows = normalized.split(/\r\n|\r|\n/);

  const lines: ParsedStockLine[] = [];
  const invalid: Array<{ lineNumber: number; reason: string }> = [];

  rows.forEach((value, index) => {
    const lineNumber = index + 1;
    const raw = value.trim();
    if (!raw) return;

    if (raw.length > MAX_STOCK_LINE_LENGTH) {
      invalid.push({
        lineNumber,
        reason: `Dài hơn ${MAX_STOCK_LINE_LENGTH} ký tự`,
      });
      return;
    }

    if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/.test(raw)) {
      invalid.push({ lineNumber, reason: "Chứa ký tự điều khiển" });
      return;
    }

    lines.push({
      lineNumber,
      raw,
      warning: raw.includes("|")
        ? null
        : "Không có dấu | phân tách tài khoản/mật khẩu",
    });
  });

  return { total: lines.length + invalid.length, lines, invalid };
}
