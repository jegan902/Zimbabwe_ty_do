import { describe, expect, it } from "vitest";
import { mapWithConcurrency } from "./concurrency";

const tick = (ms = 1) => new Promise((resolve) => setTimeout(resolve, ms));

describe("mapWithConcurrency", () => {
  it("never runs more than the limit at once", async () => {
    let inFlight = 0;
    let peak = 0;

    await mapWithConcurrency([1, 2, 3, 4, 5, 6, 7], 3, async (value) => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await tick();
      inFlight -= 1;
      return value;
    });

    expect(peak).toBe(3);
  });

  it("preserves the input order even when the work finishes out of order", async () => {
    const result = await mapWithConcurrency(
      [30, 5, 20, 1],
      4,
      async (value) => {
        await tick(value);
        return value * 2;
      },
    );

    expect(result).toEqual([60, 10, 40, 2]);
  });

  it("treats a limit below 1 as a single runner", async () => {
    const seen: number[] = [];
    const result = await mapWithConcurrency([1, 2, 3], 0, async (value) => {
      seen.push(value);
      return value;
    });

    expect(result).toEqual([1, 2, 3]);
    expect(seen).toEqual([1, 2, 3]);
  });

  it("returns immediately for an empty list", async () => {
    await expect(mapWithConcurrency([], 4, async () => 1)).resolves.toEqual([]);
  });
});
