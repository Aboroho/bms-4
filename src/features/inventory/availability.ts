/**
 * Client-safe availability shape shared by the pickers, the inventory list and
 * the services. Only On-hand minus Booked is sellable (policy §5.1).
 */
export type Availability = {
  onHand: number;
  booked: number;
  available: number;
  damaged: number;
  incomingTransit: number;
  outgoingTransit: number;
  complete: number;
  lost: number;
};

export const EMPTY_AVAILABILITY: Availability = {
  onHand: 0,
  booked: 0,
  available: 0,
  damaged: 0,
  incomingTransit: 0,
  outgoingTransit: 0,
  complete: 0,
  lost: 0,
};

/** Sellable units in a store: only On-hand that is not Booked. */
export function sellableOf(balance: { onHand: number; booked: number }): number {
  return balance.onHand - balance.booked;
}
