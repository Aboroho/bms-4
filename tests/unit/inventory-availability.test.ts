import { describe, expect, it } from 'vitest';
import { onHandOf, sellableOf } from '@/features/inventory/domain/availability';

describe('inventory availability buckets', () => {
  it('derives physical on-hand from stored Available and Booked balances', () => {
    expect(onHandOf({ available: 7, booked: 3 })).toBe(10);
    expect(onHandOf({ available: 0, booked: 5 })).toBe(5);
  });

  it('treats Available as the sole sellable balance', () => {
    expect(sellableOf({ available: 7 })).toBe(7);
    expect(sellableOf({ available: 0 })).toBe(0);
  });
});
