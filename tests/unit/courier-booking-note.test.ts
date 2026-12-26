import { describe, expect, it } from 'vitest';
import { courierBookingNoteWithSkus } from '@/features/courier/application/commands/book-consignment';

describe('courierBookingNoteWithSkus', () => {
  it('prepends one SKU per unit, preserving line order, before the existing note', () => {
    const note = courierBookingNoteWithSkus(
      [
        { sku: 'SKU-A', quantity: 3 },
        { sku: 'SKU-B', quantity: 2 },
      ],
      'Please handle carefully.',
    );
    expect(note).toBe('SKU-A SKU-A SKU-A SKU-B SKU-B Please handle carefully.');
  });

  it('uses the SKU list alone when there is no existing note', () => {
    expect(courierBookingNoteWithSkus([{ sku: 'X-1', quantity: 2 }], null)).toBe('X-1 X-1');
    expect(courierBookingNoteWithSkus([{ sku: 'X-1', quantity: 1 }], '   ')).toBe('X-1');
    expect(courierBookingNoteWithSkus([{ sku: 'X-1', quantity: 1 }], undefined)).toBe('X-1');
  });

  it('returns the existing note unchanged when there are no SKUs to prepend', () => {
    expect(courierBookingNoteWithSkus([], 'Call first')).toBe('Call first');
    expect(courierBookingNoteWithSkus([{ sku: 'X-1', quantity: 0 }], 'Call first')).toBe('Call first');
    expect(courierBookingNoteWithSkus([], null)).toBeNull();
  });

  it('skips blank SKUs and trims the existing note without truncating anything', () => {
    const note = courierBookingNoteWithSkus(
      [
        { sku: '  ', quantity: 5 },
        { sku: 'REAL-1', quantity: 1 },
      ],
      '  Fragile — keep upright.  ',
    );
    expect(note).toBe('REAL-1 Fragile — keep upright.');
  });

  it('never uses ×N notation', () => {
    const note = courierBookingNoteWithSkus([{ sku: 'A', quantity: 12 }], null);
    expect(note).not.toContain('×');
    expect(note).toBe(Array(12).fill('A').join(' '));
  });
});
