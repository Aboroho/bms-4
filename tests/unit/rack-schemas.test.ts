import { describe, expect, it } from 'vitest';
import { rackInSchema, rackManagementSchema, rackNumberSchema, rackOutPlanSchema, rackOutSchema, rackTransferSchema } from '@/features/inventory/schemas/rack.schema';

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
  it('normalizes rack numbers for location management', () => {
    const parsed = rackManagementSchema.parse({
      operation: 'CREATE', storeId: 'store-1', number: '12', idempotencyKey: 'rack-create-0001',
    });
    expect(parsed).toMatchObject({ operation: 'CREATE', storeId: 'store-1', number: 12 });
  });

  it('requires an idempotency key and optimistic rack versions', () => {
    expect(rackManagementSchema.safeParse({ operation: 'DELETE', rackId: 'rack-1', expectedVersion: 0 }).success).toBe(false);
    expect(rackManagementSchema.safeParse({ operation: 'RENUMBER', rackId: 'rack-1', number: '2', expectedVersion: -1, idempotencyKey: 'rack-renumber-01' }).success).toBe(false);
  });

  it('validates pending rack-in and rack-out task quantities and versions', () => {
    const parsed = rackInSchema.parse({
      rackId: 'rack-1', stockItemId: 'item-1', task: 'IN', quantity: '4',
      expectedPendingVersion: 3, idempotencyKey: 'rack-in-0001',
    });
    expect(parsed).toMatchObject({ quantity: 4, expectedPendingVersion: 3 });
    expect(rackInSchema.safeParse({ ...parsed, quantity: 0 }).success).toBe(false);
    const rackOut = {
      rackId: 'rack-1', stockItemId: 'item-1', task: 'OUT', quantity: '2',
      expectedStockVersion: 3, expectedPendingVersion: 4, idempotencyKey: 'rack-out-0001',
    };
    expect(rackOutSchema.parse(rackOut)).toMatchObject({ quantity: 2, expectedStockVersion: 3 });
    expect(rackOutSchema.safeParse({ ...rackOut, expectedStockVersion: undefined }).success).toBe(false);
  });

  it('rejects stale or malformed Default out snapshots', () => {
    const valid = {
      storeId: 'store-1', stockItemId: 'item-1', expectedPendingVersion: 2, expectedPendingOut: 5,
      rows: [{ rackId: 'rack-1', quantity: 3, expectedRackQuantity: 3, expectedStockVersion: 1 }],
      idempotencyKey: 'rack-plan-0001',
    };
    expect(rackOutPlanSchema.parse(valid).rows[0]?.quantity).toBe(3);
    expect(rackOutPlanSchema.safeParse({ ...valid, rows: [{ ...valid.rows[0], quantity: 6 }] }).success).toBe(false);
    expect(rackOutPlanSchema.safeParse({ ...valid, rows: [valid.rows[0], valid.rows[0]] }).success).toBe(false);
  });

  it('accepts only one net rack-to-rack move per variant between distinct racks', () => {
    const valid = {
      storeId: 'store-1', rackAId: 'rack-a', rackBId: 'rack-b',
      moves: [{
        stockItemId: 'item-1', fromRackId: 'rack-a', toRackId: 'rack-b', quantity: '2',
        expectedRackAQuantity: 4, expectedRackAVersion: 2, expectedRackBQuantity: 0, expectedRackBVersion: 0,
      }],
      idempotencyKey: 'rack-transfer-0001',
    };
    expect(rackTransferSchema.parse(valid).moves[0]?.quantity).toBe(2);
    expect(rackTransferSchema.safeParse({ ...valid, rackBId: 'rack-a' }).success).toBe(false);
    expect(rackTransferSchema.safeParse({ ...valid, moves: [valid.moves[0], valid.moves[0]] }).success).toBe(false);
    expect(rackTransferSchema.safeParse({ ...valid, moves: [{ ...valid.moves[0], toRackId: 'rack-x' }] }).success).toBe(false);
  });
});
