import { describe, expect, it } from 'vitest';
import { orderLineSchema } from '@/features/orders/schemas/orders.schema';

/**
 * The discount contract every order-line save shares (create, full edit,
 * focused line edit). The UI's no-discount state is `{ null, null }` and
 * must always validate; a manually entered malformed amount must never
 * pass just because the empty case does. Server validation strength is
 * unchanged by the UI-side default-discount fix — these cases lock both
 * halves of that bargain.
 */
const base = { stockItemId: 'item-1', quantity: 2, unitPrice: '100.00' };

describe('order line discount shapes', () => {
  it('accepts the no-discount state (null type, null value)', () => {
    const result = orderLineSchema.safeParse({ ...base, discountType: null, discountValue: null });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.discountType).toBeNull();
      expect(result.data.discountValue).toBeNull();
    }
  });

  it('normalizes an empty amount to null (the untouched-input shape)', () => {
    const result = orderLineSchema.safeParse({ ...base, discountType: 'FIXED', discountValue: '' });
    expect(result.success).toBe(true);
    if (result.success) expect(result.data.discountValue).toBeNull();
  });

  it('accepts valid FIXED and PERCENT discounts unchanged', () => {
    for (const discount of [
      { discountType: 'FIXED' as const, discountValue: '25.50' },
      { discountType: 'PERCENT' as const, discountValue: '10' },
      { discountType: 'PERCENT' as const, discountValue: '10.5' },
    ]) {
      const result = orderLineSchema.safeParse({ ...base, ...discount });
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.discountType).toBe(discount.discountType);
        expect(result.data.discountValue).toBe(discount.discountValue);
      }
    }
  });

  it('rejects manually entered invalid amounts', () => {
    for (const discountValue of ['10.555', '-5', 'abc', '1,000', '10.5.2']) {
      const result = orderLineSchema.safeParse({ ...base, discountType: 'FIXED', discountValue });
      expect(result.success).toBe(false);
    }
  });

  it('rejects an unknown discount type', () => {
    const result = orderLineSchema.safeParse({ ...base, discountType: 'BOGO', discountValue: '10' });
    expect(result.success).toBe(false);
  });
});
