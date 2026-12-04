import { beforeAll, describe, expect, it } from "vitest";
import { hmacStockData, maskCredential } from "./crypto";

beforeAll(() => {
  // The key is resolved lazily on first use, so a test-scoped key is enough.
  process.env.ENCRYPTION_KEY = "a".repeat(64);
});

describe("hmacStockData", () => {
  it("is stable for the same line", () => {
    expect(hmacStockData("user|pass")).toBe(hmacStockData("user|pass"));
  });

  it("produces a 64 character hex digest", () => {
    expect(hmacStockData("user|pass")).toMatch(/^[0-9a-f]{64}$/);
  });

  it("differs between lines, even near-identical ones", () => {
    expect(hmacStockData("user|pass")).not.toBe(hmacStockData("user|pass2"));
    expect(hmacStockData("user|pass")).not.toBe(hmacStockData(" user|pass"));
  });
});

describe("maskCredential", () => {
  it("keeps a short account readable and hides the password", () => {
    expect(maskCredential("user|pass")).toBe("user|••••");
  });

  it("truncates a long account name", () => {
    expect(maskCredential("verylongaccount|pass")).toBe("verylo…|••••");
  });

  it("hides every extra field after the first", () => {
    expect(maskCredential("user|pass|2fa|email")).toBe("user|••••|••••|••••");
  });

  it("returns just the account when there is no separator", () => {
    expect(maskCredential("lonely")).toBe("lonely");
    expect(maskCredential("lonelyaccountname")).toBe("lonely…");
  });
});
