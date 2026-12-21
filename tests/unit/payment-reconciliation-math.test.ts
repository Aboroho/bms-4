import { describe, expect, it } from 'vitest';
import { normalizedMoney, paymentIdIdentityKey, preferredPaymentId, normalizedIdentifier } from '@/features/payments/application/commands/payment-sync-normalize';
import {
  consignmentMoneyTotal,
  apiPaymentLevelCollectedTotal,
  apiPaymentLevelChargeTotal,
} from '@/features/payments/application/commands/payment-sync-snapshot';

/**
 * Courier payment reconciliation math: a missing amount is NOT zero. Missing
 * fields must surface as null (or a PAYMENT_SNAPSHOT_INCOMPLETE error) so the
 * sync fails loudly instead of silently recording an under-payment.
 */

describe('normalizedMoney', () => {
  it('returns null for a missing amount instead of coercing it to 0', () => {
    expect(normalizedMoney(null, 'collectedAmount')).toBeNull();
    expect(normalizedMoney(undefined, 'collectedAmount')).toBeNull();
    expect(normalizedMoney('', 'collectedAmount')).toBeNull();
  });

  it('throws when the amount is required and missing — never 0', () => {
    expect(() => normalizedMoney(null, 'collectedAmount', false)).toThrowError(
      expect.objectContaining({ code: 'PAYMENT_SNAPSHOT_INCOMPLETE' }),
    );
    expect(() => normalizedMoney(undefined, 'deliveryCharge', false)).toThrowError(
      expect.objectContaining({ code: 'PAYMENT_SNAPSHOT_INCOMPLETE' }),
    );
  });

  it('normalizes valid amounts to two decimals', () => {
    expect(normalizedMoney('12.5', 'collectedAmount')).toBe('12.50');
    expect(normalizedMoney(0, 'collectedAmount')).toBe('0.00');
    expect(normalizedMoney('0', 'codCharge')).toBe('0.00');
    expect(normalizedMoney('1234', 'otherCharge')).toBe('1234.00');
  });

  it('rejects negative and malformed amounts', () => {
    expect(() => normalizedMoney('-1', 'collectedAmount')).toThrowError(
      expect.objectContaining({ code: 'PAYMENT_SNAPSHOT_INCOMPLETE' }),
    );
    expect(() => normalizedMoney('abc', 'collectedAmount')).toThrowError(
      expect.objectContaining({ code: 'PAYMENT_SNAPSHOT_INCOMPLETE' }),
    );
    expect(() => normalizedMoney('1.234', 'collectedAmount')).toThrowError(
      expect.objectContaining({ code: 'PAYMENT_SNAPSHOT_INCOMPLETE' }),
    );
  });
});

describe('consignment money totals', () => {
  const consignment = (collected: string | null, extra: Record<string, unknown> = {}) => ({
    consignmentId: 'c1',
    collectedAmount: collected,
    deliveryCharge: '10',
    codCharge: null,
    otherCharge: null,
    returnCharge: null,
    ...extra,
  });

  it('returns null for an empty batch — not 0', () => {
    expect(consignmentMoneyTotal([], 'collectedAmount')).toBeNull();
  });

  it('returns null when any consignment is missing the field — not a partial sum', () => {
    const rows = [consignment('100'), consignment(null)];
    expect(consignmentMoneyTotal(rows as never, 'collectedAmount')).toBeNull();
  });

  it('sums only fully-present fields', () => {
    const rows = [consignment('100'), consignment('50.25')];
    expect(consignmentMoneyTotal(rows as never, 'collectedAmount')!.toFixed(2)).toBe('150.25');
  });

  it('prefers the payment-level total when the provider reports one', () => {
    const snapshot = {
      totalCollected: '999',
      consignments: [consignment('100'), consignment('50')],
    };
    expect(apiPaymentLevelCollectedTotal(snapshot as never)).toMatchObject({ source: 'PAYMENT_API' });
    expect(apiPaymentLevelCollectedTotal(snapshot as never).amount!.toFixed(2)).toBe('999.00');
  });

  it('falls back to the consignment sum when the payment-level total is absent', () => {
    const snapshot = {
      totalCollected: null,
      consignments: [consignment('100'), consignment('50')],
    };
    expect(apiPaymentLevelCollectedTotal(snapshot as never)).toMatchObject({ source: 'CONSIGNMENT_ROWS' });
    expect(apiPaymentLevelCollectedTotal(snapshot as never).amount!.toFixed(2)).toBe('150.00');
  });

  it('stays null (never 0) when neither level reports the amount', () => {
    const snapshot = {
      totalCollected: null,
      deliveryCharge: null,
      consignments: [consignment(null, { deliveryCharge: null }), consignment(null, { deliveryCharge: null })],
    };
    expect(apiPaymentLevelCollectedTotal(snapshot as never)).toEqual({ amount: null, source: null });
    expect(apiPaymentLevelChargeTotal(snapshot as never, 'deliveryCharge')).toEqual({ amount: null, source: null });
  });

  it('falls back to consignment charge sums when the payment-level charge is absent', () => {
    const snapshot = {
      deliveryCharge: null,
      consignments: [consignment('0', { deliveryCharge: '10' }), consignment('0', { deliveryCharge: '15' })],
    };
    expect(apiPaymentLevelChargeTotal(snapshot as never, 'deliveryCharge').amount!.toFixed(2)).toBe('25.00');
  });
});

describe('payment matching keys', () => {
  it('treats prefixed and bare numeric Steadfast IDs as the same payment', () => {
    expect(paymentIdIdentityKey('steadfast', 'SFC12345')).toBe(paymentIdIdentityKey('steadfast', '12345'));
    expect(paymentIdIdentityKey('steadfast', 'SFC-12345')).toBe('steadfast:numeric:12345');
    expect(paymentIdIdentityKey('steadfast', 'SFC_12345')).toBe(paymentIdIdentityKey('steadfast', '12345'));
  });

  it('keeps non-numeric provider IDs opaque instead of truncating them', () => {
    const key = paymentIdIdentityKey('steadfast', 'SFC-ABC-9.1');
    expect(key).toContain('SFC-ABC-9.1');
    expect(paymentIdIdentityKey('manual', 'AbC')).toBe('manual:AbC');
  });

  it('prefers the documented SFC display form when choosing a stored ID', () => {
    expect(preferredPaymentId('steadfast', '12345', 'SFC12345')).toMatch(/^SFC/);
    expect(preferredPaymentId('steadfast', 'SFC12345', '12345')).toMatch(/^SFC/);
  });

  it('normalizes identifiers without inventing empty values', () => {
    expect(normalizedIdentifier('  abc  ')).toBe('abc');
    expect(normalizedIdentifier(123)).toBe('123');
    expect(normalizedIdentifier('')).toBeNull();
    expect(normalizedIdentifier(null)).toBeNull();
    expect(normalizedIdentifier(Number.NaN)).toBeNull();
  });
});
