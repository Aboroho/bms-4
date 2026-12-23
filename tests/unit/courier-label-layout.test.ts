import { describe, expect, it } from 'vitest';
import { DEFAULT_PRINTING_SETTINGS, parsePrintDocumentSettings, printDocumentSchemas } from '@/features/pos/shared';
import {
  COURIER_LABEL_COLUMNS,
  COURIER_LABEL_MIN_FONT_PT,
  courierLabelColumnWidths,
  courierLabelItemCells,
  formatWholeAmount,
  formatWholeTaka,
  layoutCourierLabelItems,
  wrappedCourierTextLines,
  type CourierLabelItem,
} from '@/features/pos/shared';

const measure = (text: string, fontSizePt: number) => text.length * fontSizePt * 0.55;

const item = (sku: string, quantity = 1, unitPrice = '600.00'): CourierLabelItem => ({
  sku,
  quantity,
  unitPrice,
  lineTotal: `${(quantity * 600)}.00`,
});

describe('courier label settings', () => {
  it('defaults labels to 100 by 50 mm and accepts the supported range', () => {
    expect(DEFAULT_PRINTING_SETTINGS.courierLabel.labelWidthMm).toBe(100);
    expect(DEFAULT_PRINTING_SETTINGS.courierLabel.labelHeightMm).toBe(50);
    expect(
      printDocumentSchemas['courier-label'].parse({ labelWidthMm: 40, labelHeightMm: 300, barcodePosition: 'bottom' }),
    ).toMatchObject({ labelWidthMm: 40, labelHeightMm: 300, barcodePosition: 'bottom' });
    // A side barcode cannot fit a 40 mm label; the schema says so explicitly.
    expect(printDocumentSchemas['courier-label'].safeParse({ labelWidthMm: 40, labelHeightMm: 300 }).success).toBe(false);
    expect(printDocumentSchemas['courier-label'].safeParse({ labelWidthMm: 39 }).success).toBe(false);
    expect(printDocumentSchemas['courier-label'].safeParse({ labelHeightMm: 301 }).success).toBe(false);
    expect(parsePrintDocumentSettings('courier-label', { brandName: 'Existing brand' })).toMatchObject({
      brandName: 'Existing brand',
      labelWidthMm: 100,
      labelHeightMm: 50,
    });
  });
});

describe('courier label money formatting', () => {
  it('formats displayed money as whole integers without touching stored values', () => {
    expect(formatWholeAmount('900.00')).toBe('900');
    expect(formatWholeAmount('1250.49')).toBe('1,250');
    expect(formatWholeAmount('1250.50')).toBe('1,251'); // half-up rounding
    expect(formatWholeAmount('1250.00')).toBe('1,250');
    expect(formatWholeAmount(0)).toBe('0');
    expect(formatWholeTaka('8420.50')).toBe('৳ 8,421');
  });

  it('builds item cells with the historical stored prices as whole integers', () => {
    // The stored snapshot is a discounted line: unit 900.00 × 3 → total 2700.00.
    expect(courierLabelItemCells({ sku: 'SHOE-RED-42', quantity: 3, unitPrice: '900.00', lineTotal: '2700.00' })).toEqual({
      sku: 'SHOE-RED-42',
      price: '900',
      quantity: '3',
      total: '2,700',
    });
    // Awkward stored amounts round half-up for display only.
    expect(courierLabelItemCells({ sku: 'X', quantity: 1, unitPrice: '33.335', lineTotal: '33.33' })).toMatchObject({
      price: '33',
      total: '33',
    });
  });

  it('prints the item columns in the required order', () => {
    expect(COURIER_LABEL_COLUMNS).toEqual(['SKU', 'PRICE', 'QTY', 'TOTAL PRICE']);
  });
});

describe('courier label item flow', () => {
  it('counts wrapped words and breaks a long SKU at character boundaries', () => {
    const value = wrappedCourierTextLines('SKU-12345 × 2', 35, (text) => text.length * 7);
    expect(value).toBeGreaterThan(1);
  });

  it('shares one column-width calculation between layout and renderer', () => {
    const widths = courierLabelColumnWidths(100);
    expect(widths.sku + widths.price + widths.quantity + widths.total).toBeCloseTo(100, 5);
    expect(widths.sku).toBeGreaterThan(widths.price);
  });

  it('reduces item font size before creating overflow pages', () => {
    // One row per item means a 100 × 50 mm label holds a handful of rows:
    // six items fit on one page only after the font steps down.
    const items: CourierLabelItem[] = Array.from({ length: 6 }, (_, index) => item(`SKU-${String(index + 1).padStart(3, '0')}-ABC`, index + 1));
    const layout = layoutCourierLabelItems(items, 100, 50, measure);
    expect(layout.pages).toHaveLength(1);
    expect(layout.fontSizePt).toBeLessThan(9);
    expect(layout.fontSizePt).toBeGreaterThanOrEqual(COURIER_LABEL_MIN_FONT_PT);
  });

  it('continues every item to another label after reaching the minimum font', () => {
    const items: CourierLabelItem[] = Array.from({ length: 24 }, (_, index) =>
      item(`LONG-SKU-${String(index + 1).padStart(3, '0')}-ABCDEFGHIJKLMNOPQRSTUVWXYZ`, index + 1),
    );
    const layout = layoutCourierLabelItems(items, 100, 50, measure);
    expect(layout.pages.length).toBeGreaterThan(1);
    expect(layout.pages.flat()).toEqual(items);
    expect(layout.fontSizePt).toBe(COURIER_LABEL_MIN_FONT_PT);
  });

  it('produces one empty-item page rather than dropping an order', () => {
    const layout = layoutCourierLabelItems([], 100, 50, measure);
    expect(layout.pages).toEqual([[]]);
  });
});
