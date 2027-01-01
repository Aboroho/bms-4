import type {
  CourierLabelSettings,
  LabelSheetLayoutSettings,
  NormalInvoiceSettings,
  PriceTagDocumentSettings,
  PrintDocumentId,
  RackLabelDocumentSettings,
  ThermalInvoiceSettings,
  VariantLabelDocumentSettings,
} from '@/features/pos/schemas/printing-settings.schema';

/**
 * Physical geometry for every printable document.
 *
 * All measurements are millimetres at the document level. Screen previews scale
 * a copy of the same markup; the document itself never changes size, so the
 * preview and the print engine see identical dimensions.
 */
export const MM_PER_INCH = 25.4;
export const CSS_PX_PER_INCH = 96;

export function pxToMm(px: number): number {
  return (px * 25.4) / 96;
}

export function mmToPx(mm: number): number {
  return (mm / MM_PER_INCH) * CSS_PX_PER_INCH;
}

export type PageSizeMm = { widthMm: number; heightMm: number | null };

/** Letter is 215.9 × 279.4 mm; A4 is 210 × 297 mm. */
export function paperSizeMm(size: NormalInvoiceSettings['paperSize']): { widthMm: number; heightMm: number } {
  return size === 'LETTER' ? { widthMm: 215.9, heightMm: 279.4 } : { widthMm: 210, heightMm: 297 };
}

export function thermalPageSize(settings: ThermalInvoiceSettings): PageSizeMm {
  return { widthMm: settings.paperWidthMm, heightMm: null };
}

/**
 * Roll widths offered as one-click presets in the customization workspace.
 * Any other width can be typed as a custom value and is validated by
 * `thermalInvoiceSettingsSchema` (40–120 mm) on both the client and the server.
 */
export const THERMAL_PAPER_WIDTH_PRESETS = [58, 72, 80, 110] as const;

/** Smallest content column the thermal schema allows. */
export const THERMAL_MIN_CONTENT_MM = 30;

/**
 * Widest content column that still leaves the configured side margins on
 * `paperWidthMm`. Used when the paper width changes so the text column always
 * adapts to the physical roll instead of silently outgrowing it.
 */
export function clampThermalContentWidth(
  settings: Pick<ThermalInvoiceSettings, 'contentWidthMm' | 'marginXMm'>,
  paperWidthMm: number,
): number {
  const room = paperWidthMm - settings.marginXMm * 2;
  return Math.max(THERMAL_MIN_CONTENT_MM, Math.min(settings.contentWidthMm, Math.max(THERMAL_MIN_CONTENT_MM, room)));
}

export function normalPageSize(settings: NormalInvoiceSettings): PageSizeMm {
  const paper = paperSizeMm(settings.paperSize);
  return settings.orientation === 'landscape'
    ? { widthMm: paper.heightMm, heightMm: paper.widthMm }
    : { widthMm: paper.widthMm, heightMm: paper.heightMm };
}

export function courierPageSize(settings: CourierLabelSettings): PageSizeMm {
  return { widthMm: settings.labelWidthMm, heightMm: settings.labelHeightMm };
}

/**
 * The physical page for a price-tag sheet.
 *
 * `pageOrientation` rotates the sheet; `pageWidthMm`/`pageHeightMm` always
 * describe the portrait sheet. `roll` mode prints one label per page, so the
 * page *is* the label.
 */
/**
 * Page size for every sheet/roll label document (price tag, rack label,
 * variant label). Roll mode prints one label per page at the label's own size;
 * sheet mode prints a grid whose orientation can rotate the page.
 */
export function labelSheetPageSize(settings: LabelSheetLayoutSettings): PageSizeMm {
  if (settings.layoutMode === 'roll') {
    return { widthMm: settings.labelWidthMm, heightMm: settings.labelHeightMm };
  }
  return settings.pageOrientation === 'landscape'
    ? { widthMm: settings.pageHeightMm, heightMm: settings.pageWidthMm }
    : { widthMm: settings.pageWidthMm, heightMm: settings.pageHeightMm };
}

/** How many labels fit on one label-sheet page. */
export function labelSheetLabelsPerPage(settings: LabelSheetLayoutSettings): number {
  if (settings.layoutMode === 'roll') return 1;
  return Math.max(1, settings.labelsPerRow) * Math.max(1, settings.labelsPerColumn);
}

/** Splits labels into physical pages so page breaks land on sheet boundaries. */
export function paginateLabelSheet<T>(labels: readonly T[], settings: LabelSheetLayoutSettings): T[][] {
  const perPage = labelSheetLabelsPerPage(settings);
  if (labels.length === 0) return [[]];
  const pages: T[][] = [];
  for (let index = 0; index < labels.length; index += perPage) {
    pages.push(labels.slice(index, index + perPage));
  }
  return pages;
}

/**
 * `@page` rule for a thermal receipt.
 *
 * A receipt roll has no fixed length and Chromium does not honour
 * `size: 80mm auto` — it silently falls back to the printer's default paper.
 * The page height is therefore taken from the rendered receipt, so the printed
 * page is exactly as wide and as long as the content.
 */
export function thermalPrintPageCss(settings: ThermalInvoiceSettings, contentHeightPx: number): string {
  const contentHeightMm = contentHeightPx > 0 ? pxToMm(contentHeightPx) : 200;
  // 1 mm of slack absorbs rounding; without it a receipt can spill onto a
  // second, almost-empty sheet.
  const heightMm = Math.max(40, contentHeightMm + 1);
  return `@page { size: ${settings.paperWidthMm}mm ${heightMm.toFixed(1)}mm; margin: 0; }`;
}

/** `@page` rule for a document. Written only into print documents, never the app shell. */
export function printPageCss(document: PrintDocumentId, settings: unknown): string {
  switch (document) {
    case 'thermal-invoice': {
      // Preview/fallback rule only. Chromium drops `size: … auto` entirely
      // (it would print on the printer's default paper), so every *print* job
      // for a receipt uses `thermalPrintPageCss()` with a measured height.
      const s = settings as ThermalInvoiceSettings;
      return `@page { size: ${s.paperWidthMm}mm auto; margin: 0; }`;
    }
    case 'normal-invoice': {
      const s = settings as NormalInvoiceSettings;
      const size = normalPageSize(s);
      const pageSize = s.paperSize === 'LETTER' ? 'Letter' : 'A4';
      return `@page { size: ${pageSize} ${s.orientation}; margin: 0; } /* ${size.widthMm}mm × ${size.heightMm}mm */`;
    }
    case 'courier-label': {
      const s = settings as CourierLabelSettings;
      return `@page { size: ${s.labelWidthMm}mm ${s.labelHeightMm}mm; margin: 0; }`;
    }
    case 'price-tag': {
      const s = settings as PriceTagDocumentSettings;
      const size = labelSheetPageSize(s);
      const height = size.heightMm === null ? 'auto' : `${size.heightMm}mm`;
      return `@page { size: ${size.widthMm}mm ${height}; margin: 0; }`;
    }
    case 'rack-label': {
      const s = settings as RackLabelDocumentSettings;
      const size = labelSheetPageSize(s);
      return `@page { size: ${size.widthMm}mm ${size.heightMm}mm; margin: 0; }`;
    }
    case 'variant-label': {
      const s = settings as VariantLabelDocumentSettings;
      const size = labelSheetPageSize(s);
      return `@page { size: ${size.widthMm}mm ${size.heightMm}mm; margin: 0; }`;
    }
  }
}

/**
 * Page-break rules shared by every document: a document part never splits
 * inside itself and a new part starts a new page. Using `break-before` (instead
 * of a trailing `break-after`) guarantees the last page gets no blank sheet.
 */
export const PRINT_BREAK_CSS = `
  .print-document, .print-document * { box-sizing: border-box; }
  .print-document { margin: 0; padding: 0; }
  .print-page { break-inside: avoid; page-break-inside: avoid; }
  .print-page + .print-page { break-before: page; page-break-before: always; }
  .print-document table { border-collapse: collapse; }
  .print-repeat-header thead { display: table-header-group; }
  .print-avoid-row-split tr { break-inside: avoid; page-break-inside: avoid; }
  .print-document img { max-width: 100%; object-fit: contain; }
  @media print {
    html, body { margin: 0 !important; padding: 0 !important; background: #fff !important; }
    .no-print { display: none !important; }
    .print-document, .print-document * { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  }
`;

/** Descriptive page-size caption for the preview chrome. */
export function pageSizeCaption(document: PrintDocumentId, settings: unknown): string {
  const size = (() => {
    switch (document) {
      case 'thermal-invoice': return thermalPageSize(settings as ThermalInvoiceSettings);
      case 'normal-invoice': return normalPageSize(settings as NormalInvoiceSettings);
      case 'courier-label': return courierPageSize(settings as CourierLabelSettings);
      case 'price-tag': return labelSheetPageSize(settings as PriceTagDocumentSettings);
      case 'rack-label': return labelSheetPageSize(settings as RackLabelDocumentSettings);
      case 'variant-label': return labelSheetPageSize(settings as VariantLabelDocumentSettings);
    }
  })();
  const width = Number(size.widthMm.toFixed(1));
  if (size.heightMm === null) return `${width} mm wide · continuous`;
  return `${width} × ${Number(size.heightMm.toFixed(1))} mm`;
}
