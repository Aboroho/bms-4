import { describe, expect, it } from "vitest";
import { calculateOrderTotals } from "@/features/orders/calculations";
import { availableStock, isLowStock, stockLabel } from "@/features/inventory/calculations";
import { splitAmountForPartialQuantity } from "@/features/returns/calculations";
import { assertTransition, canTransition, derivePostDispatchStatus } from "@/features/orders/status";
import { calculateProfit } from "@/features/reports/profit";
import { canAccessAssignedStore, canGrantPermission, hasPermission } from "@/lib/permissions/check";

describe("order money calculations", () => {
  it("calculates line discounts, order discount and delivery charge with cents", () => {
    const totals = calculateOrderTotals(
      [
        { quantity: 2, unitPrice: "100.00", discount: { type: "PERCENT", value: "10" } },
        { quantity: 1, unitPrice: "50.00", discount: { type: "FIXED", value: "5.50" } },
      ],
      { type: "PERCENT", value: "10" },
      "80.00",
    );
    expect(totals.grossProductAmount.toFixed(2)).toBe("250.00");
    expect(totals.lineDiscountTotal.toFixed(2)).toBe("25.50");
    expect(totals.orderDiscountAmount.toFixed(2)).toBe("22.45");
    expect(totals.netProductAmount.toFixed(2)).toBe("202.05");
    expect(totals.customerCollectable.toFixed(2)).toBe("282.05");
  });

  it("rounds a line amount once to cents and rejects discounts above the amount", () => {
    expect(calculateOrderTotals([{ quantity: 3, unitPrice: "0.335" }]).grossProductAmount.toFixed(2)).toBe("1.01");
    expect(() => calculateOrderTotals([{ quantity: 1, unitPrice: "10", discount: { type: "FIXED", value: "10.01" } }])).toThrow();
  });
});

describe("stock availability", () => {
  it("subtracts reservations and classifies low/out/negative stock", () => {
    expect(availableStock(8, 3)).toBe(5);
    expect(isLowStock(8, 3, 5)).toBe(true);
    expect(stockLabel(4, 4, 5)).toBe("OUT_OF_STOCK");
    expect(stockLabel(2, 4, 5)).toBe("NEGATIVE");
  });
});

describe("order workflow", () => {
  it("allows only declared transitions and derives mixed delivery state", () => {
    expect(canTransition("PENDING", "CONFIRMED")).toBe(true);
    expect(canTransition("PRE_ORDER", "CONFIRMED")).toBe(false);
    expect(() => assertTransition("PRE_ORDER", "CONFIRMED")).toThrow();
    expect(derivePostDispatchStatus(["DELIVERED", "DISPATCHED"])).toBe("PARTIALLY_DELIVERED");
    expect(derivePostDispatchStatus(["EXCHANGED", "DELIVERED"])).toBe("PARTIALLY_EXCHANGED");
  });
});

describe("partial return allocation", () => {
  it("assigns the rounding remainder to the retained line", () => {
    const result = splitAmountForPartialQuantity("12.35", 1, 3);
    expect(result.selected.toFixed(2)).toBe("4.12");
    expect(result.retained.toFixed(2)).toBe("8.23");
    expect(result.selected.plus(result.retained).toFixed(2)).toBe("12.35");
  });
});

describe("profit rules", () => {
  const base = { quantity: 1, netSales: "100.00", unitCost: "40.00", wasDelivered: false, inspection: "NOT_REQUIRED" as const };
  it.each([
    ["DISPATCHED", false, 0, 0],
    ["DELIVERED", true, 100, 40],
    ["EXCHANGE_PROCESSING", true, 100, 40],
    ["EXCHANGED", true, 100, 40],
    ["RETURNED", true, 100, 0],
    ["DAMAGED", true, 100, 40],
  ] as const)("applies the %s line rule", (status, wasDelivered, sales, cost) => {
    const line = { ...base, status, wasDelivered, inspection: status === "RETURNED" ? "RESTOCKED" as const : "NOT_REQUIRED" as const };
    const result = calculateProfit({ lines: [line], deliveryCharge: "10", refunds: "5", courierDeductions: "2", settlementComplete: true });
    expect(result.realisedSales.toNumber()).toBe(sales);
    expect(result.productCost.toNumber()).toBe(cost);
  });

  it("marks missing costs, pending inspection and unsettled deductions provisional", () => {
    const result = calculateProfit({
      lines: [{ ...base, status: "RETURNED", inspection: "PENDING", unitCost: null }],
      deliveryCharge: 0, refunds: 0, courierDeductions: null, settlementComplete: false,
    });
    expect(result.provisional).toBe(true);
    expect(result.missingCostLines).toBe(1);
    expect(result.provisionalInspectionLines).toBe(1);
  });
});

describe("authorization helpers", () => {
  it("enforces permission and store assignment except for administrators", () => {
    const clerk = { isAdministrator: false, permissions: new Set(["orders.view"]), assignedStoreIds: ["a"] };
    expect(hasPermission(clerk, "orders.view")).toBe(true);
    expect(hasPermission(clerk, "orders.cancel")).toBe(false);
    expect(canAccessAssignedStore(clerk, "a")).toBe(true);
    expect(canAccessAssignedStore(clerk, "b")).toBe(false);
    expect(canGrantPermission(clerk, "inventory.override")).toBe(false);
    expect(hasPermission({ ...clerk, isAdministrator: true }, "inventory.override")).toBe(true);
  });

  it("never honors administrator-only permission keys on an ordinary role", () => {
    const invalidRole = { isAdministrator: false, permissions: new Set(["inventory.override", "purchases.receive_over", "stores.manage"]) };
    expect(hasPermission(invalidRole, "inventory.override")).toBe(false);
    expect(hasPermission(invalidRole, "purchases.receive_over")).toBe(false);
    expect(hasPermission(invalidRole, "stores.manage")).toBe(false);
  });
});
