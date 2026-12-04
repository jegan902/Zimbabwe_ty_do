import { describe, expect, it } from "vitest";
import {
  normalizeIdempotencyKey,
  scopedIdempotencyKey,
} from "@/lib/utils/idempotency";
import { ValidationError } from "@/lib/utils/errors";

describe("normalizeIdempotencyKey", () => {
  it("returns undefined when the client sends no token", () => {
    expect(normalizeIdempotencyKey(undefined)).toBeUndefined();
    expect(normalizeIdempotencyKey(null)).toBeUndefined();
    expect(normalizeIdempotencyKey("   ")).toBeUndefined();
  });

  it("keeps a well-formed token and trims surrounding whitespace", () => {
    expect(normalizeIdempotencyKey("  9f8c1a2b-4c3d-4e5f  ")).toBe(
      "9f8c1a2b-4c3d-4e5f",
    );
  });

  it("accepts the uuid the storefront generates", () => {
    expect(
      normalizeIdempotencyKey("a3f1c2d4-5b6e-47a8-9c0d-1e2f3a4b5c6d"),
    ).toBe("a3f1c2d4-5b6e-47a8-9c0d-1e2f3a4b5c6d");
  });

  it("rejects too short, too long and unexpected characters", () => {
    expect(() => normalizeIdempotencyKey("short")).toThrow(ValidationError);
    expect(() => normalizeIdempotencyKey("k".repeat(129))).toThrow(
      ValidationError,
    );
    expect(() => normalizeIdempotencyKey("key with spaces")).toThrow(
      ValidationError,
    );
    expect(() => normalizeIdempotencyKey("key/with/slash")).toThrow(
      ValidationError,
    );
  });

  it("rejects non-string values instead of dropping them silently", () => {
    expect(() => normalizeIdempotencyKey(42)).toThrow(ValidationError);
    expect(() => normalizeIdempotencyKey({ key: "abc" })).toThrow(
      ValidationError,
    );
  });
});

describe("scopedIdempotencyKey", () => {
  it("stays undefined when no token was supplied", () => {
    expect(scopedIdempotencyKey("user_1")).toBeUndefined();
  });

  it("scopes the token to the buyer so two customers never collide", () => {
    const a = scopedIdempotencyKey("user_1", "9f8c1a2b");
    const b = scopedIdempotencyKey("user_2", "9f8c1a2b");

    expect(a).toBe("order:user_1:9f8c1a2b");
    expect(b).toBe("order:user_2:9f8c1a2b");
    expect(a).not.toBe(b);
  });
});
