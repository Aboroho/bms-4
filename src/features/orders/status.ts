export type InternalOrderStatus =
  | "PENDING" | "PRE_ORDER" | "ON_HOLD" | "CONFIRMED" | "READY_TO_DISPATCH" | "DISPATCHED"
  | "DELIVERED" | "PARTIALLY_DELIVERED" | "RETURN_PROCESSING" | "RETURNED" | "DAMAGED"
  | "EXCHANGE_PROCESSING" | "PARTIALLY_EXCHANGED" | "EXCHANGED" | "CANCELLED";

const TRANSITIONS: Record<InternalOrderStatus, readonly InternalOrderStatus[]> = {
  PENDING: ["CONFIRMED", "ON_HOLD", "CANCELLED"],
  PRE_ORDER: ["PENDING", "CANCELLED"],
  ON_HOLD: ["PENDING", "CANCELLED"],
  CONFIRMED: ["READY_TO_DISPATCH", "ON_HOLD", "CANCELLED"],
  READY_TO_DISPATCH: ["DISPATCHED", "CONFIRMED", "CANCELLED"],
  DISPATCHED: ["DELIVERED", "PARTIALLY_DELIVERED", "RETURN_PROCESSING"],
  DELIVERED: ["RETURN_PROCESSING", "EXCHANGE_PROCESSING"],
  PARTIALLY_DELIVERED: ["RETURN_PROCESSING", "EXCHANGE_PROCESSING", "DELIVERED"],
  RETURN_PROCESSING: ["RETURNED"],
  RETURNED: ["DAMAGED"],
  DAMAGED: [],
  EXCHANGE_PROCESSING: ["EXCHANGED", "DELIVERED"],
  PARTIALLY_EXCHANGED: ["EXCHANGE_PROCESSING", "EXCHANGED", "DELIVERED"],
  EXCHANGED: ["RETURN_PROCESSING", "EXCHANGE_PROCESSING"],
  CANCELLED: [],
};

export function canTransition(from: InternalOrderStatus, to: InternalOrderStatus): boolean {
  return TRANSITIONS[from].includes(to);
}

export function assertTransition(from: InternalOrderStatus, to: InternalOrderStatus): void {
  if (!canTransition(from, to)) throw new Error(`Cannot change order status from ${from.replaceAll("_", " ")} to ${to.replaceAll("_", " ")}.`);
}

export type LineState = "DISPATCHED" | "DELIVERED" | "RETURN_PROCESSING" | "RETURNED" | "DAMAGED" | "EXCHANGE_PROCESSING" | "EXCHANGED";

export function derivePostDispatchStatus(lines: readonly LineState[]): InternalOrderStatus {
  if (lines.length === 0) throw new Error("Cannot derive order status without any lines.");
  const all = (states: readonly LineState[]) => lines.every((line) => states.includes(line));
  const any = (state: LineState) => lines.includes(state);

  if (any("EXCHANGE_PROCESSING") || any("EXCHANGED")) {
    if (all(["EXCHANGED"])) return "EXCHANGED";
    if (any("EXCHANGED")) return "PARTIALLY_EXCHANGED";
    return "EXCHANGE_PROCESSING";
  }
  if (all(["RETURNED", "DAMAGED"])) {
    return all(["DAMAGED"]) ? "DAMAGED" : "RETURNED";
  }
  if (any("RETURN_PROCESSING") || any("RETURNED") || any("DAMAGED")) {
    return all(["RETURN_PROCESSING", "RETURNED", "DAMAGED"]) ? "RETURN_PROCESSING" : "PARTIALLY_DELIVERED";
  }
  if (all(["DELIVERED"])) return "DELIVERED";
  if (all(["DISPATCHED"])) return "DISPATCHED";
  if (any("DELIVERED") && any("DISPATCHED")) return "PARTIALLY_DELIVERED";
  return "DISPATCHED";
}
