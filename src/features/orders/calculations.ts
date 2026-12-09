import Decimal from "decimal.js";
import { money } from "@/lib/money";

export type Discount = { type: "FIXED" | "PERCENT"; value: Decimal.Value } | null;
export type OrderLineInput = { quantity: number; unitPrice: Decimal.Value; discount?: Discount };

export type CalculatedLine = {
  gross: Decimal;
  discount: Decimal;
  net: Decimal;
};

export type OrderTotals = {
  lines: CalculatedLine[];
  grossProductAmount: Decimal;
  lineDiscountTotal: Decimal;
  orderDiscountAmount: Decimal;
  netProductAmount: Decimal;
  deliveryCharge: Decimal;
  customerCollectable: Decimal;
};

function applyDiscount(base: Decimal, discount: Discount, label: string): Decimal {
  if (!discount) return new Decimal(0);
  const value = new Decimal(discount.value);
  if (value.isNegative()) throw new Error(`${label} cannot be negative.`);
  if (discount.type === "PERCENT") {
    if (value.gt(100)) throw new Error(`${label} cannot exceed 100%.`);
    return money(base.mul(value).div(100));
  }
  const fixed = money(value);
  if (fixed.gt(base)) throw new Error(`${label} cannot exceed the amount being discounted.`);
  return fixed;
}

export function calculateOrderTotals(
  lines: OrderLineInput[],
  orderDiscount: Discount = null,
  deliveryCharge: Decimal.Value = 0,
): OrderTotals {
  if (lines.length === 0) throw new Error("At least one order line is required.");
  let grossProductAmount = new Decimal(0);
  let lineDiscountTotal = new Decimal(0);
  const calculatedLines = lines.map((line) => {
    if (!Number.isInteger(line.quantity) || line.quantity <= 0) throw new Error("Quantity must be a whole number greater than zero.");
    const price = new Decimal(line.unitPrice);
    if (price.isNegative()) throw new Error("Unit price cannot be negative.");
    const gross = money(price.mul(line.quantity));
    const discount = applyDiscount(gross, line.discount ?? null, "Line discount");
    const net = money(gross.minus(discount));
    grossProductAmount = grossProductAmount.plus(gross);
    lineDiscountTotal = lineDiscountTotal.plus(discount);
    return { gross, discount, net };
  });
  grossProductAmount = money(grossProductAmount);
  lineDiscountTotal = money(lineDiscountTotal);
  const beforeOrderDiscount = money(grossProductAmount.minus(lineDiscountTotal));
  const orderDiscountAmount = applyDiscount(beforeOrderDiscount, orderDiscount, "Order discount");
  const netProductAmount = money(beforeOrderDiscount.minus(orderDiscountAmount));
  const delivery = money(deliveryCharge);
  if (delivery.isNegative()) throw new Error("Delivery charge cannot be negative.");
  return {
    lines: calculatedLines,
    grossProductAmount,
    lineDiscountTotal,
    orderDiscountAmount,
    netProductAmount,
    deliveryCharge: delivery,
    customerCollectable: money(netProductAmount.plus(delivery)),
  };
}

export function allocateOrderDiscount(lineNets: readonly Decimal[], discountAmount: Decimal.Value): Decimal[] {
  const totalDiscount = money(discountAmount);
  if (totalDiscount.isNegative()) throw new Error("Order discount cannot be negative.");
  const totalBase = money(lineNets.reduce((sum, line) => sum.plus(line), new Decimal(0)));
  if (totalDiscount.gt(totalBase)) throw new Error("Order discount cannot exceed the net product amount.");
  if (lineNets.length === 0) return [];
  if (totalBase.isZero()) return lineNets.map(() => new Decimal(0));
  let allocated = new Decimal(0);
  return lineNets.map((line, index) => {
    if (index === lineNets.length - 1) return money(totalDiscount.minus(allocated));
    const part = money(totalDiscount.mul(line).div(totalBase));
    allocated = allocated.plus(part);
    return part;
  });
}

export function effectiveSellingPrice(
  baseSellingPrice: Decimal.Value,
  baseDiscountPrice: Decimal.Value | null,
  variantSellingPrice: Decimal.Value | null,
  variantDiscountPrice: Decimal.Value | null,
): { listPrice: Decimal; sellingPrice: Decimal } {
  const listPrice = money(variantSellingPrice ?? baseSellingPrice);
  const discountPrice = variantDiscountPrice ?? baseDiscountPrice;
  return { listPrice, sellingPrice: money(discountPrice ?? listPrice) };
}
