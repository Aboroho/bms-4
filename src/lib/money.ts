import Decimal from "decimal.js";

Decimal.set({ precision: 24, rounding: Decimal.ROUND_HALF_UP, toExpNeg: -18, toExpPos: 24 });

export function money(value: Decimal.Value): Decimal {
  return new Decimal(value).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
}

export function formatBDT(value: Decimal.Value): string {
  const amount = money(value);
  const formatted = amount.abs().toNumber().toLocaleString("en-BD", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  return `${amount.isNegative() ? "−" : ""}৳${formatted}`;
}

export function decimalString(value: Decimal.Value | null | undefined): string | null {
  return value == null ? null : money(value).toFixed(2);
}
