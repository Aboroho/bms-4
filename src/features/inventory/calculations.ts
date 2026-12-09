export function availableStock(onHand: number, reserved: number): number {
  if (!Number.isInteger(onHand) || !Number.isInteger(reserved)) throw new Error("Stock quantities must be whole numbers.");
  return onHand - reserved;
}

export function isLowStock(onHand: number, reserved: number, threshold: number): boolean {
  if (!Number.isInteger(threshold) || threshold < 0) throw new Error("Low-stock threshold must be a non-negative whole number.");
  const available = availableStock(onHand, reserved);
  return available > 0 && available <= threshold;
}

export function stockLabel(onHand: number, reserved: number, threshold: number): "NEGATIVE" | "OUT_OF_STOCK" | "LOW_STOCK" | "IN_STOCK" {
  const available = availableStock(onHand, reserved);
  if (onHand < 0 || available < 0) return "NEGATIVE";
  if (available === 0) return "OUT_OF_STOCK";
  if (available <= threshold) return "LOW_STOCK";
  return "IN_STOCK";
}
