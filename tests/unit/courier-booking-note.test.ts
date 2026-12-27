import { describe, expect, it } from 'vitest';
import { courierBookingNoteWithSkus, descriptionForOrder } from '@/features/courier/application/commands/book-consignment';

describe('courierBookingNoteWithSkus', () => {
  it('brackets every SKU once per unit, preserving line order, before the existing note', () => {
    const note = courierBookingNoteWithSkus(
      [
        { sku: 'TS-02-BLACK-39', quantity: 2 },
        { sku: 'TS-03-WHITE-40', quantity: 1 },
      ],
      'Please handle carefully.',
    );
    expect(note).toBe('[TS-02-BLACK-39] [TS-02-BLACK-39] [TS-03-WHITE-40] Please handle carefully.');
  });

  it('wraps a single unit in brackets too', () => {
    expect(courierBookingNoteWithSkus([{ sku: 'X-1', quantity: 1 }], null)).toBe('[X-1]');
  });

  it('uses the SKU list alone when there is no existing note', () => {
    expect(courierBookingNoteWithSkus([{ sku: 'X-1', quantity: 2 }], null)).toBe('[X-1] [X-1]');
    expect(courierBookingNoteWithSkus([{ sku: 'X-1', quantity: 1 }], '   ')).toBe('[X-1]');
    expect(courierBookingNoteWithSkus([{ sku: 'X-1', quantity: 1 }], undefined)).toBe('[X-1]');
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
    expect(note).toBe('[REAL-1] Fragile — keep upright.');
  });

  it('never uses ×N quantity shorthand', () => {
    const note = courierBookingNoteWithSkus([{ sku: 'A', quantity: 12 }], null);
    expect(note).not.toContain('×');
    expect(note).toBe(Array(12).fill('[A]').join(' '));
  });

  it('counts the brackets in the formatted length the 480-character preflight validates', () => {
    // 4 units of a 118-char SKU: bare SKUs alone are 472 chars (inside the
    // limit) but the formatted note with brackets and separators is not —
    // the preflight must see (and measure) the formatted string.
    const sku = 'S'.repeat(118);
    const note = courierBookingNoteWithSkus([{ sku, quantity: 4 }], null)!;
    expect(note.length).toBeGreaterThan(480);
    expect(note).toBe(Array(4).fill(`[${sku}]`).join(' '));
  });
});
