import { describe, expect, it } from 'vitest';
import {
  DEFAULT_PRINTING_SETTINGS,
  PRINT_DOCUMENTS,
  PRINT_SETTINGS_KEYS,
  clampThermalContentWidth,
  defaultPrintDocumentSettings,
  formatPrintSettingsIssues,
  getPrintDocument,
  mergePrintDocument,
  parsePrintDocumentSettings,
  parsePrintingSettings,
  printDocumentSchemas,
  printingSettingsFromLegacy,
  savePrintDocumentSettingsSchema,
} from '@/features/pos/shared';

const baseCourier = DEFAULT_PRINTING_SETTINGS.courierLabel;

describe('per-document printing defaults', () => {
  it('gives every document its own configuration', () => {
    const thermal = defaultPrintDocumentSettings('thermal-invoice');
    const normal = defaultPrintDocumentSettings('normal-invoice');
    const courier = defaultPrintDocumentSettings('courier-label');
    const priceTag = defaultPrintDocumentSettings('price-tag');

    expect(thermal).toMatchObject({ paperWidthMm: 80, contentWidthMm: 72 });
    expect(normal).toMatchObject({ paperSize: 'A4', orientation: 'portrait' });
    expect(courier).toMatchObject({ labelWidthMm: 100, labelHeightMm: 50, brandName: '' });
    expect(priceTag).toMatchObject({ labelWidthMm: 50, labelHeightMm: 25, labelsPerRow: 3, labelsPerColumn: 8 });

    // Independent objects: mutating one cannot leak into another document.
    thermal.paperWidthMm = 58;
    expect(defaultPrintDocumentSettings('thermal-invoice').paperWidthMm).toBe(80);
    expect(parsePrintDocumentSettings('normal-invoice', undefined).paperSize).toBe('A4');
  });

  it('maps every document id to a distinct settings key', () => {
    const keys = PRINT_DOCUMENTS.map((id) => PRINT_SETTINGS_KEYS[id]);
    expect(new Set(keys).size).toBe(PRINT_DOCUMENTS.length);
    for (const id of PRINT_DOCUMENTS) {
      expect(getPrintDocument(DEFAULT_PRINTING_SETTINGS, id)).toBe(DEFAULT_PRINTING_SETTINGS[PRINT_SETTINGS_KEYS[id]]);
    }
  });

  it('fills partial values with the document defaults', () => {
    const courier = parsePrintDocumentSettings('courier-label', { labelWidthMm: 120 });
    expect(courier.labelWidthMm).toBe(120);
    expect(courier.labelHeightMm).toBe(baseCourier.labelHeightMm);
    expect(courier.brandName).toBe('');
    expect(courier.showCod).toBe(true);
  });

  it('keeps the label catalogue complete when only one label is supplied', () => {
    const thermal = parsePrintDocumentSettings('thermal-invoice', {
      labels: { invoice: 'Bill' },
    });
    expect(thermal.labels.invoice).toBe('Bill');
    expect(thermal.labels.subtotal).toBe(DEFAULT_PRINTING_SETTINGS.thermalInvoice.labels.subtotal);
    expect(thermal.labels.totalPayable).toBe(DEFAULT_PRINTING_SETTINGS.thermalInvoice.labels.totalPayable);
  });
});

describe('document isolation', () => {
  it('a corrupt document falls back without resetting its siblings', () => {
    const settings = parsePrintingSettings({
      thermalInvoice: { paperWidthMm: 500 },
      normalInvoice: { paperSize: 'LETTER' },
      courierLabel: { labelWidthMm: 64, brandName: 'Brand' },
      priceTag: { labelsPerRow: 3 },
    });

    // Invalid thermal value fell back to defaults …
    expect(settings.thermalInvoice.paperWidthMm).toBe(80);
    // … while the other documents kept their valid values.
    expect(settings.normalInvoice.paperSize).toBe('LETTER');
    expect(settings.courierLabel.labelWidthMm).toBe(64);
    expect(settings.courierLabel.brandName).toBe('Brand');
    expect(settings.priceTag.labelsPerRow).toBe(3);
  });

  it('saving one document leaves the rest untouched', () => {
    const current = parsePrintingSettings({
      normalInvoice: { paperSize: 'LETTER', marginXMm: 20 },
      courierLabel: { labelWidthMm: 110 },
    });
    const merged = mergePrintDocument(current, 'courier-label', { ...current.courierLabel, brandName: 'New brand' });

    expect(merged.courierLabel.brandName).toBe('New brand');
    expect(merged.normalInvoice.paperSize).toBe('LETTER');
    expect(merged.normalInvoice.marginXMm).toBe(20);
    expect(merged.thermalInvoice).toEqual(current.thermalInvoice);
    expect(merged.priceTag).toEqual(current.priceTag);
  });

  it('never throws for junk stored values', () => {
    for (const junk of [null, undefined, 42, 'text', [], { thermalInvoice: 'nope' }]) {
      expect(() => parsePrintingSettings(junk)).not.toThrow();
      expect(parsePrintingSettings(junk).courierLabel.labelWidthMm).toBe(100);
    }
  });
});

describe('legacy compatibility', () => {
  it('carries legacy invoice values into the matching documents', () => {
    const settings = printingSettingsFromLegacy(
      {
        businessName: 'Legacy Store',
        businessAddress: '12 Old Road',
        businessPhone: '01700000000',
        footerMessage: 'Thank you',
        thermalPaperWidthMm: 58,
        thermalContentWidthMm: 52,
        thermalFontSizePt: 8,
        thermalShowLogo: true,
        courierLabelWidthMm: 100,
        courierLabelHeightMm: 50,
        normalPaperSize: 'LETTER',
        normalOrientation: 'landscape',
        normalMarginXmm: 10,
      },
      {
        labelWidthMm: 40,
        labelHeightMm: 20,
        layoutMode: 'roll',
        labelsPerRow: 2,
        labelsPerColumn: 4,
        barcodeHeightMm: 12,
      },
    );

    expect(settings.thermalInvoice).toMatchObject({
      paperWidthMm: 58,
      contentWidthMm: 52,
      fontSizePt: 8,
      showLogo: true,
      businessName: 'Legacy Store',
      businessAddress: '12 Old Road',
      footerMessage: 'Thank you',
    });
    expect(settings.normalInvoice).toMatchObject({
      paperSize: 'LETTER',
      orientation: 'landscape',
      marginXMm: 10,
      businessName: 'Legacy Store',
    });
    expect(settings.courierLabel).toMatchObject({ labelWidthMm: 100, brandName: 'Legacy Store' });
    expect(settings.priceTag).toMatchObject({
      labelWidthMm: 40,
      labelHeightMm: 20,
      layoutMode: 'roll',
      labelsPerRow: 2,
      labelsPerColumn: 4,
    });
  });

  it('invalid legacy values fall back to safe defaults instead of crashing', () => {
    const settings = printingSettingsFromLegacy(
      { thermalPaperWidthMm: 'wide', normalPaperSize: 'A3', courierLabelWidthMm: -5 },
      { labelsPerRow: Number.NaN, pageOrientation: 'diagonal' },
    );

    expect(settings.thermalInvoice.paperWidthMm).toBe(80);
    expect(settings.normalInvoice.paperSize).toBe('A4');
    expect(settings.courierLabel.labelWidthMm).toBe(100);
    expect(settings.priceTag.labelsPerColumn).toBe(8);
    expect(settings.priceTag.pageOrientation).toBe('portrait');
  });

  it('a legacy value that becomes invalid under the new schema still resolves', () => {
    // The old price-tag form allowed a 5 mm barcode; the new schema requires 6 mm.
    const settings = printingSettingsFromLegacy({}, { barcodeHeightMm: 5 });
    expect(settings.priceTag.barcodeHeightMm).toBe(
      DEFAULT_PRINTING_SETTINGS.priceTag.barcodeHeightMm,
    );
  });
});

describe('validation', () => {
  it('validates the thermal paper width on the schema both sides share', () => {
    const thermal = defaultPrintDocumentSettings('thermal-invoice');
    const schema = printDocumentSchemas['thermal-invoice'];

    // Common rolls and a custom width are all accepted once the text column
    // has been re-fitted to the paper (which is what the panel does).
    for (const width of [58, 80, 105]) {
      const contentWidthMm = clampThermalContentWidth(thermal, width);
      expect(schema.safeParse({ ...thermal, paperWidthMm: width, contentWidthMm }).success).toBe(true);
    }
    // Impractical dimensions are refused — never silently corrected.
    for (const width of [0, 39, 121, 500]) {
      const parsed = schema.safeParse({ ...thermal, paperWidthMm: width });
      expect(parsed.success).toBe(false);
    }
    expect(schema.safeParse({ ...thermal, paperWidthMm: 'wide' }).success).toBe(false);

    // The workspace validates the exact payload it is about to send.
    expect(
      savePrintDocumentSettingsSchema.safeParse({
        document: 'thermal-invoice',
        settings: { ...thermal, paperWidthMm: 58, contentWidthMm: clampThermalContentWidth(thermal, 58) },
      }).success,
    ).toBe(true);
    expect(
      savePrintDocumentSettingsSchema.safeParse({ document: 'thermal-invoice', settings: { ...thermal, paperWidthMm: 200 } })
        .success,
    ).toBe(false);
  });

  it('names the offending field when a save is refused', () => {
    const thermal = defaultPrintDocumentSettings('thermal-invoice');
    const parsed = printDocumentSchemas['thermal-invoice'].safeParse({ ...thermal, paperWidthMm: 500 });
    expect(parsed.success).toBe(false);
    if (parsed.success) return;
    const message = formatPrintSettingsIssues(parsed.error);
    expect(message).toContain('Invalid printing settings');
    expect(message).toContain('paperWidthMm');
    expect(message).toContain('Maximum 120 mm');
  });

  it('rejects a thermal content column wider than the paper', () => {
    const result = printDocumentSchemas['thermal-invoice'].safeParse({
      paperWidthMm: 58,
      contentWidthMm: 60,
    });
    expect(result.success).toBe(false);
  });

  it('rejects price-tag rows that do not fit the sheet', () => {
    const result = printDocumentSchemas['price-tag'].safeParse({
      pageWidthMm: 100,
      sheetMarginXMm: 5,
      labelsPerRow: 5,
      labelWidthMm: 40,
      labelGapMm: 2,
    });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues.some((issue) => issue.path.includes('labelsPerRow'))).toBe(true);
    }
  });

  it('rejects an unscannable barcode area on a courier label', () => {
    const result = printDocumentSchemas['courier-label'].safeParse({
      labelWidthMm: 40,
      labelHeightMm: 50,
      barcodePosition: 'right',
    });
    expect(result.success).toBe(false);
  });

  it('rejects colours that are not #rrggbb and out-of-range sizes', () => {
    expect(printDocumentSchemas['normal-invoice'].safeParse({ textColor: 'black' }).success).toBe(false);
    expect(printDocumentSchemas['thermal-invoice'].safeParse({ marginTopMm: 40 }).success).toBe(false);
    expect(printDocumentSchemas['price-tag'].safeParse({ labelsPerRow: 0 }).success).toBe(false);
  });

  it('accepts one document at a time when saving', () => {
    expect(savePrintDocumentSettingsSchema.safeParse({
      document: 'courier-label',
      settings: { labelWidthMm: 110 },
    }).success).toBe(true);
    expect(savePrintDocumentSettingsSchema.safeParse({
      document: 'courier-label',
      settings: { labelWidthMm: 10 },
    }).success).toBe(false);
    expect(savePrintDocumentSettingsSchema.safeParse({
      document: 'thermal-receipt',
      settings: {},
    }).success).toBe(false);
  });
});

describe('field visibility and labels', () => {
  it('exposes visibility flags and editable labels for both invoices', () => {
    const visibility = [
      'showBusinessName',
      'showLogo',
      'showCustomerPhone',
      'showCashier',
      'itemsShowSku',
      'itemsShowVariant',
      'itemsShowUnitPrice',
      'totalsShowSubtotal',
      'totalsShowTotalPayable',
      'showFooter',
      'totalsShowCod',
      'totalsShowOutstanding',
    ] as const;
    for (const document of ['thermal-invoice', 'normal-invoice'] as const) {
      const defaults = defaultPrintDocumentSettings(document) as unknown as Record<string, unknown>;
      for (const key of visibility) {
        expect(typeof defaults[key], `${document}.${key}`).toBe('boolean');
      }
      const labels = defaults.labels as Record<string, string>;
      for (const key of ['totalPayable', 'totalPaid', 'subtotal', 'cod', 'outstanding', 'delivery']) {
        expect(typeof labels[key], `${document}.labels.${key}`).toBe('string');
        expect(labels[key].length).toBeGreaterThan(0);
      }
    }
  });

  it('exposes courier and price-tag content toggles', () => {
    expect(DEFAULT_PRINTING_SETTINGS.courierLabel).toMatchObject({
      showBrand: true,
      showOrderCode: true,
      showCustomerName: true,
      showPhone: true,
      showAddress: true,
      showCourierName: true,
      showConsignment: true,
      showCod: true,
      showItems: true,
      showBarcode: true,
    });
    expect(DEFAULT_PRINTING_SETTINGS.priceTag).toMatchObject({
      showSku: true,
      showProductName: false,
      showVariant: false,
      showPrice: true,
      showBarcode: true,
      barcodeShowNumber: true,
    });
  });
});
