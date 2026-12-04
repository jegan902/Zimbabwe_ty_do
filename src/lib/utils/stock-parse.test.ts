import { describe, expect, it } from "vitest";
import { MAX_STOCK_LINE_LENGTH, parseStockFile } from "./stock-parse";

describe("parseStockFile", () => {
  it("returns nothing for an empty file", () => {
    const parsed = parseStockFile("");
    expect(parsed.total).toBe(0);
    expect(parsed.lines).toHaveLength(0);
    expect(parsed.invalid).toHaveLength(0);
  });

  it("strips a BOM and splits on CRLF, CR and LF", () => {
    const parsed = parseStockFile("\uFEFFa|1\r\nb|2\rc|3\nd|4");
    expect(parsed.total).toBe(4);
    expect(parsed.lines.map((line) => line.raw)).toEqual([
      "a|1",
      "b|2",
      "c|3",
      "d|4",
    ]);
  });

  it("skips blank and whitespace-only lines but keeps real line numbers", () => {
    const parsed = parseStockFile("first|1\n\n   \nsecond|2\n");
    expect(parsed.total).toBe(2);
    expect(parsed.lines[0].lineNumber).toBe(1);
    expect(parsed.lines[1].lineNumber).toBe(4);
  });

  it("trims whitespace around each credential line", () => {
    const parsed = parseStockFile("   user|pass   ");
    expect(parsed.lines[0].raw).toBe("user|pass");
  });

  it("warns (without dropping the line) when the separator is missing", () => {
    const parsed = parseStockFile("user|pass\nlonelyaccount");
    expect(parsed.total).toBe(2);
    expect(parsed.lines).toHaveLength(2);
    expect(parsed.lines[0].warning).toBeNull();
    expect(parsed.lines[1].warning).toMatch(/\|/);
  });

  it("rejects lines longer than the limit", () => {
    const parsed = parseStockFile("a".repeat(MAX_STOCK_LINE_LENGTH + 1));
    expect(parsed.total).toBe(1);
    expect(parsed.lines).toHaveLength(0);
    expect(parsed.invalid[0].lineNumber).toBe(1);
    expect(parsed.invalid[0].reason).toContain(String(MAX_STOCK_LINE_LENGTH));
  });

  it("accepts a line exactly at the length limit", () => {
    const parsed = parseStockFile("a".repeat(MAX_STOCK_LINE_LENGTH));
    expect(parsed.lines).toHaveLength(1);
    expect(parsed.invalid).toHaveLength(0);
  });

  it("rejects lines carrying control characters", () => {
    const parsed = parseStockFile("user|pass\nbad\u0001line\nok|line");
    expect(parsed.lines.map((line) => line.raw)).toEqual([
      "user|pass",
      "ok|line",
    ]);
    expect(parsed.invalid).toEqual([
      { lineNumber: 2, reason: "Chứa ký tự điều khiển" },
    ]);
    expect(parsed.total).toBe(3);
  });
});
