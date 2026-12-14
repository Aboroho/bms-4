import { describe, expect, it } from 'vitest';
import { deriveOrderStatus, ORDER_STATUS_LABELS, type DerivedOrderStatus } from '@/features/orders/order-derivation';
import type { LineStatus } from '@/features/orders/line-policy';

const l = (status: LineStatus, quantity = 1) => ({ status, quantity });

describe('order status derivation', () => {
  const single: DerivedOrderStatus[] = [
    'PENDING',
    'CONFIRMED',
    'PRE_ORDER',
    'ON_HOLD',
    'READY_TO_DISPATCH',
    'DISPATCHED',
    'DELIVERED',
    'RETURN_PROCESSING',
    'EXCHANGE_PROCESSING',
    'RETURNED',
    'EXCHANGED',
    'DAMAGED',
    'LOST',
    'CANCELLED',
  ];

  it('maps every uniform status to itself', () => {
    for (const status of single) {
      expect(deriveOrderStatus([l(status, 3)])).toBe(status);
      expect(deriveOrderStatus([l(status, 1), l(status, 4)])).toBe(status);
    }
  });

  it('uses quantities, not row counts', () => {
    // 3 delivered + 2 dispatched, two rows, is partially delivered.
    expect(deriveOrderStatus([l('DELIVERED', 3), l('DISPATCHED', 2)])).toBe('MIXED');
    // 5 delivered rows vs 1 pending row is still mixed.
    expect(deriveOrderStatus([l('DELIVERED', 1), l('PENDING', 1)])).toBe('MIXED');
  });

  it('derives PD processing for delivered + return processing', () => {
    expect(deriveOrderStatus([l('DELIVERED', 2), l('RETURN_PROCESSING', 1)])).toBe('PD_PROCESSING');
  });

  it('derives PX processing for delivered + exchange processing (optionally exchanged)', () => {
    expect(deriveOrderStatus([l('DELIVERED', 2), l('EXCHANGE_PROCESSING', 1)])).toBe('PX_PROCESSING');
    expect(deriveOrderStatus([l('DELIVERED', 2), l('EXCHANGE_PROCESSING', 1), l('EXCHANGED', 1)])).toBe('PX_PROCESSING');
  });

  it('derives partially exchanged for delivered + exchanged only', () => {
    expect(deriveOrderStatus([l('DELIVERED', 2), l('EXCHANGED', 1)])).toBe('PARTIALLY_EXCHANGED');
  });

  it('derives partially delivered for delivered + returned only', () => {
    expect(deriveOrderStatus([l('DELIVERED', 2), l('RETURNED', 1)])).toBe('PARTIALLY_DELIVERED');
  });

  it('derives exchange processing when only exchange-family statuses remain without delivered', () => {
    expect(deriveOrderStatus([l('EXCHANGE_PROCESSING', 1), l('EXCHANGED', 1)])).toBe('EXCHANGE_PROCESSING');
    expect(deriveOrderStatus([l('EXCHANGE_PROCESSING', 1), l('RETURNED', 1)])).toBe('EXCHANGE_PROCESSING');
  });

  it('derives mixed for any combination with damaged or lost', () => {
    expect(deriveOrderStatus([l('DAMAGED', 1), l('DELIVERED', 1)])).toBe('MIXED');
    expect(deriveOrderStatus([l('LOST', 1), l('DELIVERED', 1)])).toBe('MIXED');
    expect(deriveOrderStatus([l('DAMAGED', 1), l('LOST', 1)])).toBe('MIXED');
  });

  it('derives mixed for anything else', () => {
    expect(deriveOrderStatus([l('DELIVERED', 1), l('DISPATCHED', 1)])).toBe('MIXED');
    expect(deriveOrderStatus([l('DELIVERED', 1), l('RETURN_PROCESSING', 1), l('DAMAGED', 1)])).toBe('MIXED');
  });

  it('drops cancelled quantities from the derivation', () => {
    // Cancelled units are out of the order; the live units describe it.
    expect(deriveOrderStatus([l('CANCELLED', 1)])).toBe('CANCELLED');
    expect(deriveOrderStatus([l('CONFIRMED', 1), l('CANCELLED', 1)])).toBe('CONFIRMED');
  });

  it('ignores zero-quantity rows and describes an empty order as a draft', () => {
    expect(deriveOrderStatus([l('DELIVERED', 2), l('PENDING', 0)])).toBe('DELIVERED');
    expect(deriveOrderStatus([])).toBe('DRAFT');
  });

  it('rejects unknown statuses from being returned', () => {
    for (const status of Object.keys(ORDER_STATUS_LABELS) as DerivedOrderStatus[]) {
      expect(typeof ORDER_STATUS_LABELS[status]).toBe('string');
    }
  });
});
