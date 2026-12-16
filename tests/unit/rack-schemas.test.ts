import { describe, expect, it } from 'vitest';
import { rackMutationSchema, rackNumberSchema } from '@/features/inventory/rack-schemas';

describe('rack number validation', () => {
  it.each(['1', '9', '10', '2147483647'])('accepts canonical positive integer %s', (value) => {
    expect(rackNumberSchema.parse(value)).toBe(Number(value));
  });

  it.each(['', '0', '00', '01', '007', '-1', '1.5', '2147483648', '1e2'])('rejects invalid rack number %s', (value) => {
    expect(rackNumberSchema.safeParse(value).success).toBe(false);
  });

  it('trims surrounding whitespace without accepting leading zeroes', () => {
    expect(rackNumberSchema.parse(' 12 ')).toBe(12);
    expect(rackNumberSchema.safeParse(' 007 ').success).toBe(false);
  });
});

describe('rack mutation validation', () => {
  it('normalizes rack numbers and whole quantities from form values', () => {
    const parsed = rackMutationSchema.parse({
      operation: 'CREATE',
      storeId: 'store-1',
      number: '12',
      idempotencyKey: 'rack-create-0001',
    });
    expect(parsed).toMatchObject({ operation: 'CREATE', storeId: 'store-1', number: 12 });

    const stock = rackMutationSchema.parse({
      operation: 'SET_STOCK',
      rackId: 'rack-1',
      stockItemId: 'item-1',
      quantity: '0',
      expectedVersion: 0,
      idempotencyKey: 'rack-stock-0001',
    });
    expect(stock).toMatchObject({ quantity: 0, expectedVersion: 0 });
  });

  it('requires an idempotency key and optimistic row versions', () => {
    expect(rackMutationSchema.safeParse({ operation: 'DELETE', rackId: 'rack-1', expectedVersion: 0 }).success).toBe(false);
    expect(rackMutationSchema.safeParse({
      operation: 'SET_STOCK',
      rackId: 'rack-1',
      stockItemId: 'item-1',
      quantity: 2,
      expectedVersion: -1,
      idempotencyKey: 'rack-stock-0001',
    }).success).toBe(false);
  });
});
