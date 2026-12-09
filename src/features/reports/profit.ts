import Decimal from "decimal.js";
import { money } from "@/lib/money";

export type ProfitLine = {
  status: "DISPATCHED" | "DELIVERED" | "RETURN_PROCESSING" | "RETURNED" | "DAMAGED" | "EXCHANGE_PROCESSING" | "EXCHANGED";
  wasDelivered: boolean;
  quantity: number;
  netSales: Decimal.Value;
  unitCost: Decimal.Value | null;
  inspection: "NOT_REQUIRED" | "PENDING" | "RESTOCKED" | "DAMAGED";
};

export type ProfitInput = {
  lines: ProfitLine[];
  deliveryCharge: Decimal.Value;
  refunds: Decimal.Value;
  courierDeductions: Decimal.Value | null;
  unallocatedDeductions?: Decimal.Value;
  settlementComplete: boolean;
};

export function calculateProfit(input: ProfitInput) {
  let realisedSales = new Decimal(0);
  let productCost = new Decimal(0);
  let deliveryBilled = new Decimal(0);
  let missingCostLines = 0;
  let provisionalInspectionLines = 0;

  for (const line of input.lines) {
    let countsSales = false;
    let countsCost = false;
    if (["DELIVERED", "EXCHANGE_PROCESSING", "EXCHANGED"].includes(line.status)) {
      countsSales = true;
      countsCost = true;
    } else if (["RETURN_PROCESSING", "RETURNED", "DAMAGED"].includes(line.status)) {
      countsSales = line.wasDelivered;
      if (line.inspection === "RESTOCKED") countsCost = false;
      else countsCost = true;
      if (line.inspection === "PENDING") provisionalInspectionLines += 1;
    }

    if (countsSales) realisedSales = realisedSales.plus(line.netSales);
    if (countsCost) {
      if (line.unitCost === null) missingCostLines += 1;
      else productCost = productCost.plus(new Decimal(line.unitCost).mul(line.quantity));
    }
    if (countsSales) deliveryBilled = new Decimal(input.deliveryCharge);
  }

  const courierDeductions = input.courierDeductions === null ? new Decimal(0) : new Decimal(input.courierDeductions);
  const unallocatedDeductions = new Decimal(input.unallocatedDeductions ?? 0);
  const netProfit = money(realisedSales.plus(deliveryBilled).minus(productCost).minus(courierDeductions).minus(input.refunds));
  const provisional = missingCostLines > 0 || provisionalInspectionLines > 0 || !input.settlementComplete || input.courierDeductions === null || unallocatedDeductions.gt(0);
  return {
    realisedSales: money(realisedSales),
    deliveryChargeBilled: money(deliveryBilled),
    productCost: money(productCost),
    courierDeductions: money(courierDeductions),
    refunds: money(input.refunds),
    netProfit,
    missingCostLines,
    provisionalInspectionLines,
    unallocatedDeductions: money(unallocatedDeductions),
    provisional,
  };
}
