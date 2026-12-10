import { describe, expect, it } from "vitest";
import {
  decodeBusMessage,
  encodeBusMessage,
  RealtimeBus,
} from "@/lib/realtime/bus";

describe("encodeBusMessage / decodeBusMessage", () => {
  it("round-trips a known event", () => {
    const raw = encodeBusMessage({
      type: "order.updated",
      orderId: "o1",
      userId: "u1",
      payload: { status: "SUCCESS" },
    });

    const decoded = decodeBusMessage(raw);

    expect(decoded).not.toBeNull();
    expect(decoded!.origin).toBeTruthy();
    expect(decoded!.event).toEqual({
      type: "order.updated",
      orderId: "o1",
      userId: "u1",
      payload: { status: "SUCCESS" },
    });
  });

  it("rejects payloads that are not JSON", () => {
    expect(decodeBusMessage("not-json")).toBeNull();
    expect(decodeBusMessage("")).toBeNull();
  });

  it("rejects JSON without an origin", () => {
    expect(
      decodeBusMessage(JSON.stringify({ event: { type: "product.synced" } })),
    ).toBeNull();
    expect(
      decodeBusMessage(
        JSON.stringify({ origin: "", event: { type: "product.synced" } }),
      ),
    ).toBeNull();
    expect(
      decodeBusMessage(
        JSON.stringify({ origin: 42, event: { type: "product.synced" } }),
      ),
    ).toBeNull();
  });

  it("rejects an event without a type", () => {
    expect(
      decodeBusMessage(JSON.stringify({ origin: "instance-b", event: {} })),
    ).toBeNull();
    expect(
      decodeBusMessage(JSON.stringify({ origin: "instance-b", event: null })),
    ).toBeNull();
    expect(
      decodeBusMessage(
        JSON.stringify({ origin: "instance-b", event: "wallet.updated" }),
      ),
    ).toBeNull();
  });
});

describe("RealtimeBus.visibleTo", () => {
  it("keeps wallet and order events private to their owner (and admins)", () => {
    const event = { type: "wallet.updated", userId: "u1" } as const;

    expect(RealtimeBus.visibleTo(event, "u1", false)).toBe(true);
    expect(RealtimeBus.visibleTo(event, "u2", false)).toBe(false);
    expect(RealtimeBus.visibleTo(event, null, false)).toBe(false);
    expect(RealtimeBus.visibleTo(event, "u2", true)).toBe(true);
  });

  it("shows catalog events to everyone and supplier events to admins only", () => {
    expect(
      RealtimeBus.visibleTo(
        { type: "product.synced", supplierId: "s1" },
        null,
        false,
      ),
    ).toBe(true);
    expect(
      RealtimeBus.visibleTo(
        { type: "sync.status", supplierId: "s1" },
        "u1",
        false,
      ),
    ).toBe(false);
    expect(
      RealtimeBus.visibleTo(
        { type: "sync.status", supplierId: "s1" },
        "u1",
        true,
      ),
    ).toBe(true);
  });

  it("drops event types it does not recognise", () => {
    expect(
      RealtimeBus.visibleTo({ type: "unknown.event" } as never, "u1", true),
    ).toBe(false);
  });
});
