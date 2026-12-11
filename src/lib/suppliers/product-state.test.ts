import { describe, expect, it } from "vitest";
import { autoProductStatus } from "./product-state";

describe("autoProductStatus", () => {
  const healthy = { supplierActive: true, itemActive: true };

  it("keeps a healthy product on sale", () => {
    expect(autoProductStatus({ ...healthy, stock: 12 })).toBe("ACTIVE");
  });

  it("treats unknown stock as sellable instead of out of stock", () => {
    expect(autoProductStatus({ ...healthy, stock: null })).toBe("ACTIVE");
  });

  it("marks an explicit zero stock as out of stock", () => {
    expect(autoProductStatus({ ...healthy, stock: 0 })).toBe("OUT_OF_STOCK");
  });

  it("marks negative supplier stock as out of stock", () => {
    expect(autoProductStatus({ ...healthy, stock: -3 })).toBe("OUT_OF_STOCK");
  });

  it("hides the product while the supplier is paused", () => {
    expect(
      autoProductStatus({ supplierActive: false, itemActive: true, stock: 50 }),
    ).toBe("OUT_OF_STOCK");
  });

  it("hides the product when the supplier stopped selling the SKU", () => {
    expect(
      autoProductStatus({ supplierActive: true, itemActive: false, stock: 50 }),
    ).toBe("OUT_OF_STOCK");
  });

  it("never produces the admin-owned INACTIVE state", () => {
    const cases = [
      { supplierActive: true, itemActive: true, stock: 5 },
      { supplierActive: true, itemActive: true, stock: 0 },
      { supplierActive: false, itemActive: false, stock: null },
    ];
    for (const input of cases) {
      expect(["ACTIVE", "OUT_OF_STOCK"]).toContain(autoProductStatus(input));
    }
  });
});
