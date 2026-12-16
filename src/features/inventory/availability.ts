/**
 * Client-safe availability shape shared by pickers, inventory read models and
 * services. `available` and `booked` are stored buckets; on-hand is their sum.
 */
export type Availability = {
  /** Derived physical units in store: Available + Booked. */
  onHand: number;
  booked: number;
  /** Stored sellable units; no other bucket contributes to this figure. */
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

/** The physical on-hand count includes both available and booked units. */
export function onHandOf(balance: { available: number; booked: number }): number {
  return balance.available + balance.booked;
}

/** Available is the only sellable bucket. */
export function sellableOf(balance: { available: number }): number {
  return balance.available;
}
