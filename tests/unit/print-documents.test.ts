import { describe, expect, it } from 'vitest';
import {
  PRINT_BREAK_CSS,
  THERMAL_PAPER_WIDTH_PRESETS,
  clampThermalContentWidth,
  courierPageSize,
  mmToPx,
  normalPageSize,
  pageSizeCaption,
  labelSheetLabelsPerPage,
  labelSheetPageSize,
  paginateLabelSheet,
  paperSizeMm,
  printPageCss,
  pxToMm,
  thermalPageSize,
  thermalPrintPageCss,
} from '@/features/pos/shared';
import { defaultPrintDocumentSettings } from '@/features/pos/shared';

describe('physical page sizes', () => {
  it('uses A4 and Letter dimensions in both orientations', () => {
    expect(paperSizeMm('A4')).toEqual({ widthMm: 210, heightMm: 297 });
    expect(paperSizeMm('LETTER')).toEqual({ widthMm: 215.9, heightMm: 279.4 });

    const a4 = defaultPrintDocumentSettings('normal-invoice');
    expect(normalPageSize(a4)).toEqual({ widthMm: 210, heightMm: 297 });
    expect(normalPageSize({ ...a4, orientation: 'landscape' })).toEqual({ widthMm: 297, heightMm: 210 });
  });

  it('gives a thermal receipt a fixed width and continuous length', () => {
    const thermal = defaultPrintDocumentSettings('thermal-invoice');
    expect(thermalPageSize(thermal)).toEqual({ widthMm: 80, heightMm: null });
    expect(thermalPageSize({ ...thermal, paperWidthMm: 58 })).toEqual({ widthMm: 58, heightMm: null });
  });

  it('follows the configured roll width for every supported thermal size', () => {
    const thermal = defaultPrintDocumentSettings('thermal-invoice');
    // 58 mm and 80 mm are the common rolls; a custom width behaves the same.
    for (const width of [58, 80, 105]) {
      const settings = { ...thermal, paperWidthMm: width };
      expect(thermalPageSize(settings)).toEqual({ widthMm: width, heightMm: null });
      expect(pageSizeCaption('thermal-invoice', settings)).toContain(`${width} mm wide`);
      // Preview and print must agree on the physical width.
      expect(thermalPrintPageCss(settings, 1000)).toContain(`size: ${width}mm`);
      expect(printPageCss('thermal-invoice', settings)).toContain(`size: ${width}mm`);
    }
    expect(THERMAL_PAPER_WIDTH_PRESETS).toContain(58);
    expect(THERMAL_PAPER_WIDTH_PRESETS).toContain(80);
  });

  it('re-fits the thermal content column when the roll gets narrower', () => {
    const thermal = defaultPrintDocumentSettings('thermal-invoice');
    expect(thermal.contentWidthMm).toBe(72);

    // 58 mm roll with 2 mm side margins leaves 54 mm of printable content.
    expect(clampThermalContentWidth(thermal, 58)).toBe(54);
    // Widening the roll never grows the content column on its own.
    expect(clampThermalContentWidth(thermal, 110)).toBe(72);
    // Extra side margins shrink it further, but never below the schema minimum.
    expect(clampThermalContentWidth({ ...thermal, marginXMm: 10 }, 58)).toBe(38);
    expect(clampThermalContentWidth({ ...thermal, marginXMm: 30 }, 40)).toBe(30);
  });

  it('uses the configured label size for courier labels', () => {
    const courier = defaultPrintDocumentSettings('courier-label');
    expect(courierPageSize(courier)).toEqual({ widthMm: 100, heightMm: 50 });
  });

  it('rotates the price-tag sheet but keeps roll pages at label size', () => {
    const tag = defaultPrintDocumentSettings('price-tag');
    expect(labelSheetPageSize(tag)).toEqual({ widthMm: 210, heightMm: 297 });
    expect(labelSheetPageSize({ ...tag, pageOrientation: 'landscape' })).toEqual({ widthMm: 297, heightMm: 210 });
    expect(labelSheetPageSize({ ...tag, layoutMode: 'roll' })).toEqual({
      widthMm: tag.labelWidthMm,
      heightMm: tag.labelHeightMm,
    });
  });

  it('converts millimetres with the 96 dpi CSS ratio', () => {
    expect(mmToPx(25.4)).toBeCloseTo(96, 5);
    expect(mmToPx(0)).toBe(0);
  });
});

describe('price tag pagination', () => {
  const labels = Array.from({ length: 30 }, (_, index) => ({ id: `label-${index}` }));

  it('fills a sheet row by row before starting a new page', () => {
    const tag = defaultPrintDocumentSettings('price-tag');
    expect(labelSheetLabelsPerPage(tag)).toBe(24);

    const pages = paginateLabelSheet(labels, tag);
    expect(pages).toHaveLength(2);
    expect(pages[0]).toHaveLength(24);
    expect(pages[1]).toHaveLength(6);
    // Print order is preserved across the page break.
    expect(pages.flat().map((label) => label.id)).toEqual(labels.map((label) => label.id));
  });

  it('prints one label per page in roll mode', () => {
    const tag = { ...defaultPrintDocumentSettings('price-tag'), layoutMode: 'roll' as const };
    expect(labelSheetLabelsPerPage(tag)).toBe(1);
    const pages = paginateLabelSheet(labels.slice(0, 3), tag);
    expect(pages).toHaveLength(3);
    expect(pages.every((page) => page.length === 1)).toBe(true);
  });

  it('honours the configured rows and columns', () => {
    const tag = { ...defaultPrintDocumentSettings('price-tag'), labelsPerRow: 2, labelsPerColumn: 2 };
    expect(labelSheetLabelsPerPage(tag)).toBe(4);
    expect(paginateLabelSheet(labels.slice(0, 10), tag).map((page) => page.length)).toEqual([4, 4, 2]);
  });

  it('returns a single empty page when nothing is selected', () => {
    expect(paginateLabelSheet([], defaultPrintDocumentSettings('price-tag'))).toEqual([[]]);
  });
});

describe('print page CSS', () => {
  it('emits a physical @page rule per document and nothing else', () => {
    const thermal = defaultPrintDocumentSettings('thermal-invoice');
    const normal = defaultPrintDocumentSettings('normal-invoice');
    const courier = defaultPrintDocumentSettings('courier-label');
    const tag = defaultPrintDocumentSettings('price-tag');

    expect(printPageCss('thermal-invoice', thermal)).toContain('size: 80mm auto');
    expect(printPageCss('normal-invoice', normal)).toContain('size: A4 portrait');
    expect(printPageCss('normal-invoice', { ...normal, paperSize: 'LETTER', orientation: 'landscape' })).toContain(
      'size: Letter landscape',
    );
    expect(printPageCss('courier-label', courier)).toContain('size: 100mm 50mm');
    expect(printPageCss('price-tag', tag)).toContain('size: 210mm 297mm');
    expect(printPageCss('price-tag', { ...tag, layoutMode: 'roll' })).toContain(
      `size: ${tag.labelWidthMm}mm ${tag.labelHeightMm}mm`,
    );

    for (const css of [
      printPageCss('thermal-invoice', thermal),
      printPageCss('normal-invoice', normal),
      printPageCss('courier-label', courier),
      printPageCss('price-tag', tag),
    ]) {
      expect(css).toContain('margin: 0');
      expect(css.match(/@page/g)).toHaveLength(1);
    }
  });

  it('gives a thermal receipt a page as long as its printed content', () => {
    const thermal = defaultPrintDocumentSettings('thermal-invoice');
    // 760.5 mm of content on an 80 mm roll: Chromium ignores `auto`, so the
    // height must be stated explicitly or the receipt prints on A4/Letter.
    const css = thermalPrintPageCss(thermal, 760.5 * (96 / 25.4));
    expect(css).toContain('size: 80mm 761.5mm');
    // The measured rule carries the configured width, not a hardcoded one.
    expect(thermalPrintPageCss({ ...thermal, paperWidthMm: 58 }, 760.5 * (96 / 25.4))).toContain('size: 58mm');
    expect(css).toContain('margin: 0');
    expect(css).not.toContain('auto');

    // A very short receipt still gets a printable page, never a zero height.
    expect(thermalPrintPageCss(thermal, 0)).toContain('size: 80mm 201.0mm');
    expect(thermalPrintPageCss(thermal, 1)).toContain('size: 80mm 40.0mm');
    expect(pxToMm(96)).toBeCloseTo(25.4, 6);
  });

  it('breaks before a new page instead of after the last one', () => {
    expect(PRINT_BREAK_CSS).toContain('.print-page + .print-page { break-before: page;');
    expect(PRINT_BREAK_CSS).not.toContain('break-after: page');
    expect(PRINT_BREAK_CSS).toContain('page-break-inside: avoid');
  });

  it('describes the page size for the preview chrome', () => {
    expect(pageSizeCaption('thermal-invoice', defaultPrintDocumentSettings('thermal-invoice'))).toBe(
      '80 mm wide · continuous',
    );
    expect(pageSizeCaption('courier-label', defaultPrintDocumentSettings('courier-label'))).toContain('100');
    expect(pageSizeCaption('courier-label', defaultPrintDocumentSettings('courier-label'))).toContain('50');
  });
});
