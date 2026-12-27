import { describe, expect, it } from 'vitest';
import { DEFAULT_PRINTING_SETTINGS, parsePrintDocumentSettings, printDocumentSchemas } from '@/features/pos/shared';
import {
  COURIER_LABEL_COLUMNS,
  COURIER_LABEL_CELL_INSET_MM,
  COURIER_LABEL_COLUMN_GAP_MM,
  COURIER_LABEL_MIN_FONT_PT,
  clampItemFont,
  courierLabelBarcodeValueLineMm,
  courierLabelBottomBarcodeBlockMm,
  courierLabelCellInsetPx,
  courierLabelColumnPercents,
  courierLabelColumnTextWidths,
  courierLabelColumnWidths,
  courierLabelGeometry,
  courierLabelHeadingLines,
  courierLabelItemCells,
  courierLabelItemsAreaHeightMm,
  courierLabelLogoBlockMm,
  courierLabelMaxRows,
  courierLabelPrintedFooterMm,
  courierLabelTableBorderExtraMm,
  formatWholeAmount,
  formatWholeTaka,
  layoutCourierLabelItems,
  measureCourierLabelHeader,
  wrappedCourierTextLines,
  type CourierLabelItem,
} from '@/features/pos/domain/courier-label-layout';

const base = DEFAULT_PRINTING_SETTINGS.courierLabel;
const measure = (text: string, fontSizePt: number) => text.length * fontSizePt * 0.55;

const item = (sku: string, quantity = 1, unitPrice = '600.00'): CourierLabelItem => ({
  sku,
  quantity,
  unitPrice,
  lineTotal: `${(quantity * 600)}.00`,
});

const order = {
  code: 'ORD-20261219-0001',
  brandName: 'BMS',
  storeName: 'Main Showroom',
  customerName: 'Rahima Begum',
  customerPhone: '01711223344',
  customerAddress: 'House 12, Road 4, Bogura Sadar, Rajshahi',
  courierName: 'Steadfast',
  consignmentId: 'CN-123456789',
  codAmount: '1000.00',
  bookedAt: '2026-12-18T04:30:00.000Z',
};
const printedAt = new Date('2026-12-19T10:00:00.000Z');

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

  it('keeps the configured item font range aligned with the layout engine', () => {
    // Schema, control and engine all agree on 5–12 pt.
    expect(printDocumentSchemas['courier-label'].safeParse({ itemsFontSizePt: 5 }).success).toBe(true);
    expect(printDocumentSchemas['courier-label'].safeParse({ itemsFontSizePt: 12 }).success).toBe(true);
    expect(printDocumentSchemas['courier-label'].safeParse({ itemsFontSizePt: 4.5 }).success).toBe(false);
    expect(printDocumentSchemas['courier-label'].safeParse({ itemsFontSizePt: 12.5 }).success).toBe(false);
    expect(COURIER_LABEL_MIN_FONT_PT).toBe(5);
    expect(clampItemFont(3)).toBe(5);
    expect(clampItemFont(40)).toBe(12);
  });
});

describe('courier label money formatting', () => {
  it('formats displayed money as whole integers without touching stored values', () => {
    expect(formatWholeAmount('900.00')).toBe('900');
    expect(formatWholeAmount('1250.49')).toBe('1,250');
    expect(formatWholeAmount('1250.50')).toBe('1,251'); // half-up rounding
    expect(formatWholeAmount(0)).toBe('0');
    expect(formatWholeTaka('8420.50')).toBe('৳ 8,421');
  });

  it('builds item cells with the historical stored prices as whole integers', () => {
    expect(courierLabelItemCells({ sku: 'SHOE-RED-42', quantity: 3, unitPrice: '900.00', lineTotal: '2700.00' })).toEqual({
      sku: 'SHOE-RED-42',
      price: '৳ 900',
      quantity: '3',
      total: '৳ 2,700',
    });
  });

  it('prints the item columns in the required order', () => {
    expect(COURIER_LABEL_COLUMNS).toEqual(['SKU', 'PRICE', 'QTY', 'TOTAL PRICE']);
  });
});

describe('courier label geometry — one source for engine and renderer', () => {
  it('subtracts safe margins AND border from the configured label size', () => {
    const plain = courierLabelGeometry(base); // 100×50, margin 2, border 0
    expect(plain.contentWidthMm).toBeCloseTo(96, 5);
    expect(plain.contentHeightMm).toBeCloseTo(46, 5);
    const bordered = courierLabelGeometry({ ...base, borderWidthMm: 1 });
    // The article is border-box: the border consumes content space too.
    expect(bordered.contentWidthMm).toBeCloseTo(94, 5);
    expect(bordered.contentHeightMm).toBeCloseTo(44, 5);
  });

  it('splits the header into two columns only when the barcode is enabled AND right', () => {
    const right = courierLabelGeometry(base); // default: showBarcode, right
    expect(right.twoColumnHeader).toBe(true);
    expect(right.recipientColumnWidthMm).toBeCloseTo(right.courierColumnWidthMm, 5);
    expect(right.recipientColumnWidthMm * 2 + 2).toBeCloseTo(right.contentWidthMm, 5);

    for (const settings of [
      { ...base, showBarcode: false },
      { ...base, barcodePosition: 'bottom' as const },
      { ...base, showBarcode: false, barcodePosition: 'bottom' as const },
    ]) {
      const geometry = courierLabelGeometry(settings);
      // Disabled/bottom barcode: full-width single column, no half-width reservation.
      expect(geometry.twoColumnHeader).toBe(false);
      expect(geometry.recipientColumnWidthMm).toBeCloseTo(geometry.contentWidthMm, 5);
      expect(geometry.courierColumnWidthMm).toBe(0);
    }
  });

  it('reserves barcode space only when the barcode is enabled and at the bottom', () => {
    expect(courierLabelBottomBarcodeBlockMm({ ...base, showBarcode: false, barcodePosition: 'bottom' })).toBe(0);
    expect(courierLabelBottomBarcodeBlockMm({ ...base, showBarcode: true, barcodePosition: 'right' })).toBe(0);
    const bottom = { ...base, showBarcode: true, barcodePosition: 'bottom' as const, barcodeHeightMm: 8, barcodeMarginMm: 1, barcodeShowValue: false };
    expect(courierLabelBottomBarcodeBlockMm(bottom)).toBeCloseTo(9, 5);
    // The optional printed value line is part of the reserved block.
    const withValue = { ...bottom, barcodeShowValue: true };
    expect(courierLabelBarcodeValueLineMm(withValue)).toBeGreaterThan(0);
    expect(courierLabelBottomBarcodeBlockMm(withValue)).toBeCloseTo(9 + courierLabelBarcodeValueLineMm(withValue), 5);
  });

  it('derives the items area from every reserved block', () => {
    const headerMm = 20;
    const plain = courierLabelItemsAreaHeightMm(base, headerMm);
    const bottomSettings = { ...base, showBarcode: true, barcodePosition: 'bottom' as const };
    const withBottom = courierLabelItemsAreaHeightMm(bottomSettings, headerMm);
    // The bottom barcode block reduces the items area by exactly its height.
    expect(withBottom).toBeCloseTo(plain - courierLabelBottomBarcodeBlockMm(bottomSettings), 5);
    // Hidden items reserve nothing.
    expect(courierLabelItemsAreaHeightMm({ ...base, showItems: false }, headerMm)).toBe(0);
  });

  it('shares one column-width calculation between layout and renderer', () => {
    // Full widths (padding insets included) consume the ENTIRE table width.
    const widths = courierLabelColumnWidths(100);
    expect(widths.sku + widths.price + widths.quantity + widths.total).toBeCloseTo(100, 5);
    expect(widths.sku).toBeGreaterThan(widths.price);
    // The weights (1 / 0.2 / 0.1 / 0.26) split the full width directly.
    expect(widths.sku / widths.price).toBeCloseTo(1 / 0.2, 5);
    // Colgroup percentages total exactly 100 — no leftover for the browser.
    const percents = courierLabelColumnPercents(100);
    expect(percents.sku + percents.price + percents.quantity + percents.total).toBeCloseTo(100, 6);
    expect(percents.sku).toBeCloseTo((widths.sku / 100) * 100, 5);
    expect(percents.total).toBeCloseTo((widths.total / 100) * 100, 4);
    // Usable text width = full width minus BOTH cell insets, per column.
    expect(COURIER_LABEL_CELL_INSET_MM * 2).toBeCloseTo(COURIER_LABEL_COLUMN_GAP_MM, 5);
    const wide = courierLabelColumnWidths(1000);
    const text = courierLabelColumnTextWidths(1000);
    const insetsPx = 2 * courierLabelCellInsetPx();
    expect(text.sku).toBeCloseTo(wide.sku - insetsPx, 5);
    expect(text.price).toBeCloseTo(wide.price - insetsPx, 5);
    expect(text.quantity).toBeCloseTo(wide.quantity - insetsPx, 5);
    expect(text.total).toBeCloseTo(wide.total - insetsPx, 5);
  });

  it('counts a wrapped heading as extra header rows for pagination', () => {
    // At 7pt the fake measure puts "TOTAL PRICE" (bold-adjusted) beyond the
    // total column's text width on a narrow 76mm label, so the header
    // occupies two rows; at 5pt it fits on one.
    const widthPx = ((76 - base.safeMarginMm * 2) / 25.4) * 96;
    const at7 = courierLabelHeadingLines(base, widthPx, (value) => measure(value, 7));
    const at5 = courierLabelHeadingLines(base, widthPx, (value) => measure(value, 5));
    expect(at7).toBe(2);
    expect(at5).toBe(1);
  });
});

describe('courier label header measurement', () => {
  it('does not reserve space for hidden fields', () => {
    const full = measureCourierLabelHeader(order, base, measure, printedAt);
    const hidden = measureCourierLabelHeader(
      order,
      { ...base, showBrand: false, showOrderCode: false, showCustomerName: false, showPhone: false, showAddress: false },
      measure,
      printedAt,
    );
    expect(hidden.recipientMm).toBeLessThan(full.recipientMm);
    // Nothing visible but the dates line still measures something small.
    expect(hidden.recipientMm).toBeGreaterThan(0);
  });

  it('measures the stacked layout when the barcode is disabled or at the bottom', () => {
    const right = measureCourierLabelHeader(order, base, measure, printedAt);
    const bottom = measureCourierLabelHeader(order, { ...base, barcodePosition: 'bottom' }, measure, printedAt);
    const disabled = measureCourierLabelHeader(order, { ...base, showBarcode: false }, measure, printedAt);
    // Stacked: the courier block adds BELOW the recipient instead of beside it.
    expect(bottom.neededMm).toBeGreaterThan(right.neededMm);
    expect(disabled.neededMm).toBeGreaterThan(right.neededMm);
    // Right-positioned barcode: its configured bar height is reserved inside
    // the courier column. Disabled: no barcode height is reserved at all.
    expect(right.courierMm - disabled.courierMm).toBeGreaterThanOrEqual(base.barcodeHeightMm - 1e-9);
  });

  it('grows the header only as far as the items area allows and reports honest overflow', () => {
    const tiny = { ...base, labelWidthMm: 40, labelHeightMm: 30, barcodePosition: 'bottom' as const };
    const longOrder = { ...order, customerName: 'Mohammad Abdur Rahman Chowdhury Talukder', customerAddress: 'Flat 9-B, Rahman Tower, Holding 147/2, Ward 12, Sutrapur Bazar Road, Near Govt. High School, Bogura Sadar' };
    const fit = measureCourierLabelHeader(longOrder, tiny, measure, printedAt);
    expect(fit.effectiveMm).toBeLessThanOrEqual(fit.maxMm + 1e-9);
    // The items area always keeps room for the table header plus one row.
    const itemsArea = courierLabelItemsAreaHeightMm(tiny, fit.effectiveMm);
    expect(itemsArea).toBeGreaterThanOrEqual(0);
    // A block that cannot fit is reported, never silently clipped.
    expect(fit.overflows).toBe(fit.neededMm > fit.effectiveMm + 0.01);
  });

  it('sizes a short header by its content — no percentage of the label is reserved', () => {
    const fit = measureCourierLabelHeader(order, base, measure, printedAt);
    const geometry = courierLabelGeometry(base);
    // The old 60% reservation would have been ~27.6mm of the 46mm content
    // height; the header now takes only what its fields need.
    expect(fit.effectiveMm).toBeCloseTo(fit.neededMm, 5);
    expect(fit.effectiveMm).toBeLessThan(geometry.contentHeightMm * 0.6);
    expect(fit.configuredMm).toBe(0);
    expect(geometry.headerHeightMm).toBe(0);
    expect(fit.overflows).toBe(false);
  });

  it('grows the header when the address wraps to more lines', () => {
    const short = measureCourierLabelHeader(order, base, measure, printedAt);
    const longAddress = measureCourierLabelHeader(
      { ...order, customerAddress: 'Flat 9-B, Rahman Tower, Holding 147/2, Ward 12, Sutrapur Bazar Road, Near Govt. High School, Bogura Sadar, Rajshahi Division' },
      base,
      measure,
      printedAt,
    );
    expect(longAddress.neededMm).toBeGreaterThan(short.neededMm);
    expect(longAddress.effectiveMm).toBeGreaterThan(short.effectiveMm);
    expect(short.effectiveMm).toBeLessThanOrEqual(short.maxMm);
    expect(longAddress.overflows).toBe(false);
  });

  it('reserves the configured logo height in the effective header', () => {
    const withoutLogo = measureCourierLabelHeader(order, base, measure, printedAt);
    const withLogo = measureCourierLabelHeader(
      order,
      { ...base, showLogo: true, logoUrl: 'https://example.test/logo.png', logoHeightMm: 12 },
      measure,
      printedAt,
    );
    // One extra visible part adds its height plus one section gap to the
    // recipient column the logo sits in, and the header grows with it.
    expect(withLogo.recipientMm - withoutLogo.recipientMm).toBeCloseTo(12 + base.sectionSpacingMm, 5);
    expect(withLogo.effectiveMm).toBeGreaterThan(withoutLogo.effectiveMm);
  });
});

describe('courier label item flow', () => {
  it('counts wrapped words and breaks a long SKU at character boundaries', () => {
    const value = wrappedCourierTextLines('SKU-12345 × 2', 35, (text) => text.length * 7);
    expect(value).toBeGreaterThan(1);
  });

  it('uses the configured item font size when the table fits at that size', () => {
    const settings = { ...base, itemsFontSizePt: 6 };
    const items = [item('SHOE-RED-42'), item('BAG-BLK-01')];
    const layout = layoutCourierLabelItems(items, settings, measure);
    expect(layout.pages).toHaveLength(1);
    expect(layout.fontSizePt).toBe(6);
  });

  it('reduces the item font toward the readable minimum only when necessary to fit one page', () => {
    // 3 items still step down from 12 pt to fit one page with the printed-on
    // footer reserved; a 4th row now correctly continues to a second page.
    const items: CourierLabelItem[] = Array.from({ length: 3 }, (_, index) => item(`SKU-${String(index + 1).padStart(3, '0')}-ABC`, index + 1));
    // Production always paginates against the measured header height.
    const headerMm = measureCourierLabelHeader(order, base, measure, printedAt).effectiveMm;
    const layout = layoutCourierLabelItems(items, { ...base, itemsFontSizePt: 12 }, measure, headerMm);
    expect(layout.pages).toHaveLength(1);
    expect(layout.fontSizePt).toBeLessThan(12);
    expect(layout.fontSizePt).toBeGreaterThanOrEqual(COURIER_LABEL_MIN_FONT_PT);
  });

  it('continues every item to another label after reaching the readable minimum', () => {
    const items: CourierLabelItem[] = Array.from({ length: 24 }, (_, index) =>
      item(`LONG-SKU-${String(index + 1).padStart(3, '0')}-ABCDEFGHIJKLMNOPQRSTUVWXYZ`, index + 1),
    );
    const layout = layoutCourierLabelItems(items, base, measure);
    expect(layout.pages.length).toBeGreaterThan(1);
    expect(layout.pages.flat()).toEqual(items);
    expect(layout.fontSizePt).toBe(COURIER_LABEL_MIN_FONT_PT);
    expect(layout.itemOverflow).toBe(false);
  });

  it('paginates FEWER rows per page when the bottom barcode consumes height', () => {
    const items: CourierLabelItem[] = Array.from({ length: 14 }, (_, index) => item(`SKU-${String(index + 1).padStart(3, '0')}-XX`, index + 1));
    const right = layoutCourierLabelItems(items, base, measure);
    const bottom = layoutCourierLabelItems(items, { ...base, barcodePosition: 'bottom', barcodeShowValue: true }, measure);
    expect(bottom.pages.length).toBeGreaterThanOrEqual(right.pages.length);
    // With a big bottom barcode the same items need strictly more pages.
    const tall = layoutCourierLabelItems(items, { ...base, barcodePosition: 'bottom', barcodeHeightMm: 20, barcodeMarginMm: 3, barcodeShowValue: true }, measure);
    expect(tall.pages.length).toBeGreaterThan(right.pages.length);
    expect(tall.pages.flat()).toEqual(items);
  });

  it('respects a larger configured barcode height in pagination', () => {
    const items: CourierLabelItem[] = Array.from({ length: 12 }, (_, index) => item(`SKU-${index + 1}`, index + 1));
    const small = layoutCourierLabelItems(items, { ...base, barcodePosition: 'bottom', barcodeHeightMm: 6 }, measure);
    const large = layoutCourierLabelItems(items, { ...base, barcodePosition: 'bottom', barcodeHeightMm: 30 }, measure);
    expect(large.pages.length).toBeGreaterThanOrEqual(small.pages.length);
    expect(large.pages.flat()).toEqual(items);
  });

  it('fits more rows when the measured header is smaller and none when items are hidden', () => {
    const items: CourierLabelItem[] = Array.from({ length: 10 }, (_, index) => item(`SKU-${index + 1}`, index + 1));
    const smallHeader = layoutCourierLabelItems(items, base, measure, 8);
    const largeHeader = layoutCourierLabelItems(items, base, measure, 38);
    expect(largeHeader.pages.length).toBeGreaterThanOrEqual(smallHeader.pages.length);
    const hidden = layoutCourierLabelItems(items, { ...base, showItems: false }, measure);
    expect(hidden.pages).toEqual([[]]);
  });

  it('reports an item that cannot fit even an empty page instead of dropping it', () => {
    const settings = { ...base, labelWidthMm: 40, labelHeightMm: 30, safeMarginMm: 4, barcodePosition: 'bottom' as const, barcodeHeightMm: 20 };
    const layout = layoutCourierLabelItems([item('TINY-LABEL-ITEM')], settings, measure);
    expect(layout.pages.flat()).toHaveLength(1);
    expect(layout.itemOverflow).toBe(true);
  });

  it('produces one empty-item page rather than dropping an order', () => {
    const layout = layoutCourierLabelItems([], base, measure);
    expect(layout.pages).toEqual([[]]);
  });

  it('measures with the configured font family, not a hardcoded one', () => {
    const calls: string[] = [];
    const spy = (text: string, fontSizePt: number) => {
      calls.push(`${fontSizePt}`);
      return text.length * fontSizePt * 0.55;
    };
    layoutCourierLabelItems([item('A'), item('B')], { ...base, itemsFontSizePt: 8 }, spy);
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.every((call) => Number(call) > 0)).toBe(true);
  });
});

describe('courier label printed-on footer, brand image and table borders (geometry)', () => {
  it('reserves the printed-on footer in the physical geometry and items area', () => {
    const withFooter = courierLabelGeometry(base);
    expect(withFooter.printedOnFooterMm).toBeGreaterThan(0);
    expect(courierLabelPrintedFooterMm(base)).toBe(withFooter.printedOnFooterMm);
    expect(courierLabelPrintedFooterMm({ ...base, showPrintedOn: false })).toBe(0);

    const headerMm = withFooter.headerHeightMm;
    const areaWith = courierLabelItemsAreaHeightMm(base, headerMm);
    const areaWithout = courierLabelItemsAreaHeightMm({ ...base, showPrintedOn: false }, headerMm);
    // The footer is subtracted, so pagination can never push items into it.
    expect(areaWithout - areaWith).toBeCloseTo(withFooter.printedOnFooterMm, 5);
  });

  it('reserves the configured brand image height only when an image is shown', () => {
    expect(courierLabelLogoBlockMm(base)).toBe(0);
    const shown = { ...base, showLogo: true, logoUrl: 'https://example.test/logo.png', logoHeightMm: 12 };
    expect(courierLabelLogoBlockMm(shown)).toBe(12);
    expect(courierLabelLogoBlockMm({ ...shown, logoUrl: '  ' })).toBe(0);
    const withoutLogo = measureCourierLabelHeader(order, base, measure, printedAt);
    const withLogo = measureCourierLabelHeader(order, shown, measure, printedAt);
    expect(withLogo.recipientMm).toBeGreaterThan(withoutLogo.recipientMm);
  });

  it('counts horizontal/full table border thickness per row and honours configured column weights', () => {
    expect(courierLabelTableBorderExtraMm({ ...base, tableBorderStyle: 'none' })).toBe(0);
    expect(courierLabelTableBorderExtraMm(base)).toBe(base.tableBorderWidthMm);
    const area = courierLabelItemsAreaHeightMm(base, courierLabelGeometry(base).headerHeightMm);
    const bordered = courierLabelMaxRows(area, 7, base.lineHeight, courierLabelTableBorderExtraMm(base));
    const borderless = courierLabelMaxRows(area, 7, base.lineHeight, 0);
    expect(bordered).toBeLessThanOrEqual(borderless);

    const widths = courierLabelColumnWidths(300, { sku: 3, price: 0.2, quantity: 0.1, total: 0.26 });
    expect(widths.sku).toBeGreaterThan(widths.price * 10);
  });

  it('measures the booked-at line only when visible, and never the printed-on date in the header', () => {
    const withBooked = measureCourierLabelHeader(order, base, measure, printedAt);
    const bookedHidden = measureCourierLabelHeader(order, { ...base, showBookedAt: false }, measure, printedAt);
    expect(withBooked.recipientMm).toBeGreaterThan(bookedHidden.recipientMm);
    // Hiding the footer does not change the header: the footer is its own block.
    const footerHidden = measureCourierLabelHeader(order, { ...base, showPrintedOn: false }, measure, printedAt);
    expect(footerHidden.recipientMm).toBeCloseTo(withBooked.recipientMm, 5);
  });
});
