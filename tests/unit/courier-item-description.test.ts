import { describe, expect, it } from 'vitest';
import { descriptionForOrder } from '@/features/courier/application/commands/book-consignment';

/*
 * The courier `item_description`: SKU + saved unit price × quantity =
 * extended amount, whole takas, bounded to Steadfast's 255 characters
 * without ever cutting through an SKU or an amount. Lines here mirror the
 * `loadBookingOrder` selection (cancelled lines are already excluded by
 * the query's `where`, so they never reach this function).
 */
type Line = Parameters<typeof descriptionForOrder>[0][number];
type LineOverrides = Partial<Pick<Line, 'sku' | 'quantity' | 'productTitle' | 'variantLabel'> & { unitPrice: string; lineTotal: string; lineDiscount: string }>;

// The Prisma select returns Decimal money; the tests feed the same values as
// strings (as serialized JSON would) and cast the finished row.
const line = (overrides: LineOverrides): Line =>
  ({
    productTitle: 'Ignored Title',
    variantLabel: 'Ignored Variant',
    sku: 'TS-02-BLACK-39',
    quantity: 1,
    status: 'PENDING',
    unitPrice: '1200.00',
    lineTotal: '1200.00',
    lineDiscount: '0.00',
    ...overrides,
  }) as unknown as Line;

describe('descriptionForOrder', () => {
  it('prints SKU, integer unit price, quantity and extended amount — never the title or variant', () => {
    const description = descriptionForOrder([line({ quantity: 2, lineTotal: '2400.00' })]);
    expect(description).toBe('TS-02-BLACK-39 1,200৳ × 2 = 2,400৳');
    expect(description).not.toContain('Ignored');
  });

  it('joins multiple lines with commas in order-line sequence', () => {
    const description = descriptionForOrder([
      line({ quantity: 2, lineTotal: '2400.00' }),
      line({ sku: 'TS-03-WHITE-40', quantity: 1, unitPrice: '1500.00', lineTotal: '1500.00' }),
    ]);
    expect(description).toBe('TS-02-BLACK-39 1,200৳ × 2 = 2,400৳, TS-03-WHITE-40 1,500৳ × 1 = 1,500৳');
  });

  it('rounds half-up to whole integers with thousands separators (display only)', () => {
    const description = descriptionForOrder([
      line({ sku: 'ROUND-1', quantity: 3, unitPrice: '1250.50', lineTotal: '3751.50' }),
      line({ sku: 'ROUND-2', quantity: 1, unitPrice: '999.49', lineTotal: '999.49' }),
    ]);
    // 1,250.50 → 1,251 (half-up); 3 × 1,250.50 = 3,751.50 → 3,752; 999.49 → 999.
    expect(description).toBe('ROUND-1 1,251৳ × 3 = 3,752৳, ROUND-2 999৳ × 1 = 999৳');
  });

  it('spells out the line discount so the equation stays truthful against the stored line total', () => {
    // lineTotal = (unitPrice × qty) − lineDiscount = 2,400 − 200 = 2,200.
    const description = descriptionForOrder([
      line({ quantity: 2, unitPrice: '1200.00', lineTotal: '2200.00', lineDiscount: '200.00' }),
    ]);
    expect(description).toBe('TS-02-BLACK-39 1,200৳ × 2 = 2,400৳ - 200৳ = 2,200৳');
  });

  it('prints a placeholder for a blank SKU instead of falling back to the product title', () => {
    const description = descriptionForOrder([line({ sku: '  ', quantity: 1, unitPrice: '500.00', lineTotal: '500.00' })]);
    expect(description).toBe('— 500৳ × 1 = 500৳');
  });

  it('returns the parcel fallback for an empty order', () => {
    expect(descriptionForOrder([])).toBe('Order parcel');
  });

  it('keeps whole entries inside 255 chars and summarises the remainder instead of cutting an SKU', () => {
    const lines = Array.from({ length: 30 }, (_, index) =>
      line({
        sku: `VERY-LONG-SKU-${String(index).padStart(2, '0')}-ABCDEF`,
        quantity: 1,
        unitPrice: '12345.00',
        lineTotal: '12345.00',
      }),
    );
    const description = descriptionForOrder(lines);
    expect(description.length).toBeLessThanOrEqual(255);
    expect(description).toContain('+');
    expect(description).toContain('more item');
    // Every SKU fragment that appears is a whole entry — no partial SKU at the cut.
    const cut = description.slice(0, description.indexOf(' +'));
    for (const part of cut.split(', ')) {
      expect(part).toMatch(/^VERY-LONG-SKU-\d{2}-ABCDEF 12,345৳ × 1 = 12,345৳$/);
    }
  });

  it('falls back to an item count when even the first entry cannot fit', () => {
    const description = descriptionForOrder([
      line({ sku: 'S'.repeat(300), quantity: 2, unitPrice: '100.00', lineTotal: '200.00' }),
    ]);
    expect(description).toBe('2 item(s) in parcel');
    expect(description.length).toBeLessThanOrEqual(255);
  });
});
