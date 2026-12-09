import Decimal from "decimal.js";
import { money } from "@/lib/money";

export function splitAmountForPartialQuantity(amount: Decimal.Value, selectedQuantity: number, totalQuantity: number): { selected: Decimal; retained: Decimal } {
  if (!Number.isInteger(selectedQuantity) || !Number.isInteger(totalQuantity) || selectedQuantity <= 0 || selectedQuantity >= totalQuantity) {
    throw new Error("A partial split must leave at least one unit on each line.");
  }
  const original = money(amount);
  const selected = money(original.mul(selectedQuantity).div(totalQuantity));
  const retained = money(original.minus(selected));
  return { selected, retained };
}
