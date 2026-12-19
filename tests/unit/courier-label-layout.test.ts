import { describe, expect, it } from 'vitest';
import { DEFAULT_INVOICE_SETTINGS, invoiceSettingsSchema, parseInvoiceSettings } from '@/features/pos/schemas/invoice-settings.schema';
import {
  COURIER_LABEL_MIN_FONT_PT,
  formatCourierLabelItem,
  layoutCourierLabelItems,
  wrappedCourierTextLines,
  type CourierLabelItem,
} from '@/features/pos/domain/courier-label-layout';

const measure = (text: string, fontSizePt: number) => text.length * fontSizePt * 0.55;

describe('courier label settings', () => {
  it('defaults labels to 100 by 50 mm and accepts the supported range', () => {
    expect(DEFAULT_INVOICE_SETTINGS.courierLabelWidthMm).toBe(100);
    expect(DEFAULT_INVOICE_SETTINGS.courierLabelHeightMm).toBe(50);
    expect(invoiceSettingsSchema.parse({ courierLabelWidthMm: 40, courierLabelHeightMm: 300 })).toMatchObject({
      courierLabelWidthMm: 40,
      courierLabelHeightMm: 300,
    });
    expect(invoiceSettingsSchema.safeParse({ courierLabelWidthMm: 39 }).success).toBe(false);
    expect(invoiceSettingsSchema.safeParse({ courierLabelHeightMm: 301 }).success).toBe(false);
    expect(parseInvoiceSettings({ businessName: 'Existing brand' })).toMatchObject({
      businessName: 'Existing brand',
      courierLabelWidthMm: 100,
      courierLabelHeightMm: 50,
    });
  });
});

describe('courier label item flow', () => {
  it('prints only SKU and quantity with a readable multiplication separator', () => {
    expect(formatCourierLabelItem({ sku: 'BAG-BLK-01', quantity: 3 })).toBe('BAG-BLK-01 × 3');
  });

  it('counts wrapped words and breaks a long SKU at character boundaries', () => {
    const value = wrappedCourierTextLines('SKU-12345 × 2', 35, (text) => text.length * 7);
    expect(value).toBeGreaterThan(1);
  });

  it('reduces item font size before creating overflow pages', () => {
    const items: CourierLabelItem[] = Array.from({ length: 30 }, (_, index) => ({
      sku: `SKU-${String(index + 1).padStart(3, '0')}-ABC`,
      quantity: index + 1,
    }));
    const layout = layoutCourierLabelItems(items, 100, 50, measure);
    expect(layout.pages).toHaveLength(1);
    expect(layout.fontSizePt).toBeLessThan(9);
    expect(layout.fontSizePt).toBeGreaterThanOrEqual(COURIER_LABEL_MIN_FONT_PT);
  });

  it('continues every item to another label after reaching the minimum font', () => {
    const items: CourierLabelItem[] = Array.from({ length: 24 }, (_, index) => ({
      sku: `LONG-SKU-${String(index + 1).padStart(3, '0')}-ABCDEFGHIJKLMNOPQRSTUVWXYZ`,
      quantity: index + 1,
    }));
    const layout = layoutCourierLabelItems(items, 40, 40, measure);
    expect(layout.fontSizePt).toBe(COURIER_LABEL_MIN_FONT_PT);
    expect(layout.pages.length).toBeGreaterThan(1);
    expect(layout.pages.flat()).toEqual(items);
  });

  it('produces one empty-item page rather than dropping an order', () => {
    const layout = layoutCourierLabelItems([], 100, 50, measure);
    expect(layout.pages).toEqual([[]]);
  });
});
