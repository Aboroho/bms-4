import { z } from 'zod';

/**
 * Printing settings for every printable document.
 *
 * Each document owns a typed configuration with its own defaults, validation
 * and stored representation. Documents never share a flat bag of unrelated
 * fields: a thermal receipt setting cannot be written by saving a price tag.
 *
 * The legacy `pos.invoice_settings` and `pos.price_tag_settings` records are
 * still read once (`printingSettingsFromLegacy`) so an existing installation
 * keeps its widths, margins, fonts and notes after this refactor.
 */
export const PRINTING_SETTINGS_KEY = 'pos.printing_settings';
/** Historical keys, read once as defaults and never rewritten by the new pages. */
export const LEGACY_INVOICE_SETTINGS_KEY = 'pos.invoice_settings';
export const LEGACY_PRICE_TAG_SETTINGS_KEY = 'pos.price_tag_settings';

export const PRINT_DOCUMENTS = ['thermal-invoice', 'normal-invoice', 'courier-label', 'price-tag', 'rack-label', 'variant-label'] as const;
export type PrintDocumentId = (typeof PRINT_DOCUMENTS)[number];

export const PRINT_DOCUMENT_LABELS: Record<PrintDocumentId, string> = {
  'thermal-invoice': 'Thermal invoice',
  'normal-invoice': 'Normal invoice',
  'courier-label': 'Courier label',
  'price-tag': 'Price tag',
  'rack-label': 'Rack label',
  'variant-label': 'Variant label',
};

/**
 * Curated fonts only. Every entry resolves to a stack that is present in the
 * browser print engine on Windows, macOS and Linux; nothing here waits on a
 * webfont, so a print can never come out in a fallback face.
 */
export const PRINT_FONT_FAMILIES = {
  sans: { label: 'Arial / Helvetica', stack: 'Arial, Helvetica, sans-serif', monospace: false },
  system: { label: 'System UI', stack: "system-ui, -apple-system, 'Segoe UI', Roboto, Arial, sans-serif", monospace: false },
  serif: { label: 'Georgia / Times', stack: "Georgia, 'Times New Roman', Times, serif", monospace: false },
  mono: { label: 'Courier / monospace', stack: "'Courier New', Courier, 'Liberation Mono', monospace", monospace: true },
  condensed: { label: 'Arial Narrow', stack: "'Arial Narrow', 'Helvetica Neue Condensed', Arial, sans-serif", monospace: false },
} as const;

export const PRINT_FONT_IDS = ['sans', 'system', 'serif', 'mono', 'condensed'] as const;
export type PrintFontId = (typeof PRINT_FONT_IDS)[number];

export function printFontStack(id: PrintFontId): string {
  return PRINT_FONT_FAMILIES[id].stack;
}

export const PRINT_TEXT_ALIGNMENTS = ['left', 'center', 'right'] as const;
export type PrintAlignment = (typeof PRINT_TEXT_ALIGNMENTS)[number];

export const PRINT_FONT_WEIGHTS = ['400', '600', '700', '800'] as const;
export type PrintFontWeight = (typeof PRINT_FONT_WEIGHTS)[number];

export const PRINT_FONT_STYLES = ['normal', 'italic'] as const;
export type PrintFontStyle = (typeof PRINT_FONT_STYLES)[number];

export const PRINT_TEXT_TRANSFORMS = ['none', 'uppercase', 'lowercase', 'capitalize'] as const;
export type PrintTextTransform = (typeof PRINT_TEXT_TRANSFORMS)[number];

const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;

const color = (fallback: string) => z.string().trim().regex(HEX_COLOR, 'Use a #rrggbb colour').default(fallback);
const fontFamily = (fallback: PrintFontId) => z.enum(PRINT_FONT_IDS).default(fallback);
const align = (fallback: PrintAlignment) => z.enum(PRINT_TEXT_ALIGNMENTS).default(fallback);
const weight = (fallback: PrintFontWeight) => z.enum(PRINT_FONT_WEIGHTS).default(fallback);
const mm = (min: number, max: number, fallback: number) => z.coerce.number().min(min, `Minimum ${min} mm`).max(max, `Maximum ${max} mm`).default(fallback);
const pt = (min: number, max: number, fallback: number) => z.coerce.number().min(min, `Minimum ${min} pt`).max(max, `Maximum ${max} pt`).default(fallback);
const ratio = (min: number, max: number, fallback: number) => z.coerce.number().min(min).max(max).default(fallback);
const flag = (fallback: boolean) => z.boolean().default(fallback);
const label = (fallback: string, max = 40) => z.string().trim().max(max).default(fallback);
/** Optional per-field colour: null inherits the document's text colour. */
const colorOverride = () => z.string().trim().regex(HEX_COLOR, 'Use a #rrggbb colour').nullable().default(null);
const fontStyle = (fallback: PrintFontStyle) => z.enum(PRINT_FONT_STYLES).default(fallback);
const textTransform = (fallback: PrintTextTransform) => z.enum(PRINT_TEXT_TRANSFORMS).default(fallback);
const letterSpacingEm = (fallback: number) => ratio(0, 0.5, fallback);

/**
 * One generic formatted text row: pure typography, no content of any kind.
 * The page that prints decides WHAT the row says; this decides how it looks.
 * Any document built from text rows (rack labels, variant labels, …) reuses
 * exactly this shape and its defaults.
 */
const textRowSchema = (defaults: { fontFamily?: PrintFontId; fontSizePt?: number; weight?: PrintFontWeight; align?: PrintAlignment } = {}) =>
  z
    .object({
      fontFamily: fontFamily(defaults.fontFamily ?? 'sans'),
      fontSizePt: pt(4, 36, defaults.fontSizePt ?? 10),
      weight: weight(defaults.weight ?? '700'),
      style: fontStyle('normal'),
      // null inherits the label's text colour.
      textColor: colorOverride(),
      align: align(defaults.align ?? 'center'),
      letterSpacingEm: letterSpacingEm(0),
      textTransform: textTransform('none'),
    })
    // A whole row may be missing (older stored settings): fill it with defaults.
    // `prefault` (not `default`) so the empty input still runs through the
    // object schema and every field receives its own default.
    .prefault({});

export type PrintTextRowSettings = {
  fontFamily: PrintFontId;
  fontSizePt: number;
  weight: PrintFontWeight;
  style: PrintFontStyle;
  textColor: string | null;
  align: PrintAlignment;
  letterSpacingEm: number;
  textTransform: PrintTextTransform;
};

/**
 * The label-sheet geometry shared by every sheet/roll label document. Documents
 * declare these same field names so the shared page-size/pagination engine and
 * the shared refine below serve all of them.
 */
export type LabelSheetLayoutSettings = {
  layoutMode: 'sheet' | 'roll';
  pageOrientation: 'portrait' | 'landscape';
  pageWidthMm: number;
  pageHeightMm: number;
  labelWidthMm: number;
  labelHeightMm: number;
  labelsPerRow: number;
  labelsPerColumn: number;
  labelGapMm: number;
  sheetMarginXMm: number;
  sheetMarginYMm: number;
};

const labelSheetFields = {
  labelWidthMm: mm(20, 200, 50),
  labelHeightMm: mm(10, 150, 25),
  marginXmm: mm(0, 20, 2),
  marginYmm: mm(0, 20, 1.5),
  borderWidthMm: mm(0, 2, 0),
  borderColor: color('#000000'),
  textColor: color('#000000'),
  background: color('#ffffff'),
  layoutMode: z.enum(['sheet', 'roll']).default('sheet'),
  pageOrientation: z.enum(['portrait', 'landscape']).default('portrait'),
  pageWidthMm: mm(20, 500, 210),
  pageHeightMm: mm(20, 500, 297),
  labelsPerRow: z.coerce.number().int().min(1).max(20).default(3),
  labelsPerColumn: z.coerce.number().int().min(1).max(50).default(8),
  labelGapMm: mm(0, 30, 2),
  sheetMarginXMm: mm(0, 40, 8),
  sheetMarginYMm: mm(0, 40, 8),
};

/** Sheet-fit checks shared by every label-sheet document. */
function refineLabelSheetFit(value: LabelSheetLayoutSettings, ctx: z.RefinementCtx): void {
  if (value.layoutMode !== 'sheet') return;
  const usableWidth = value.pageWidthMm - value.sheetMarginXMm * 2;
  const neededWidth = value.labelsPerRow * value.labelWidthMm + (value.labelsPerRow - 1) * value.labelGapMm;
  if (neededWidth > usableWidth + 0.01) {
    ctx.addIssue({
      code: 'custom',
      path: ['labelsPerRow'],
      message: `${value.labelsPerRow} labels per row need ${neededWidth.toFixed(1)} mm but the page leaves ${usableWidth.toFixed(1)} mm.`,
    });
  }
  const usableHeight = value.pageHeightMm - value.sheetMarginYMm * 2;
  const neededHeight = value.labelsPerColumn * value.labelHeightMm + (value.labelsPerColumn - 1) * value.labelGapMm;
  if (neededHeight > usableHeight + 0.01) {
    ctx.addIssue({
      code: 'custom',
      path: ['labelsPerColumn'],
      message: `${value.labelsPerColumn} labels per column need ${neededHeight.toFixed(1)} mm but the page leaves ${usableHeight.toFixed(1)} mm.`,
    });
  }
}

/** Invoice money lines shared by both invoice documents. */
const invoiceTotalsVisibility = {
  totalsShowSubtotal: flag(true),
  totalsShowLineDiscounts: flag(true),
  totalsShowOrderDiscount: flag(true),
  totalsShowDelivery: flag(true),
  totalsShowTotalPayable: flag(true),
  totalsShowTotalPaid: flag(true),
  totalsShowCollected: flag(true),
  totalsShowCod: flag(true),
  totalsShowOutstanding: flag(true),
  totalsShowChange: flag(true),
  totalsShowRefunded: flag(true),
};

/** Editable display labels for the money lines. */
const invoiceTotalsLabels = {
  subtotal: label('Subtotal (products)'),
  lineDiscounts: label('Line discounts'),
  orderDiscount: label('Order discount'),
  delivery: label('Delivery charge'),
  totalPayable: label('Total payable'),
  totalPaid: label('Total paid'),
  collected: label('Amount collected'),
  cod: label('Courier collectable (COD)'),
  outstanding: label('Outstanding'),
  change: label('Change'),
  refunded: label('Refunded'),
};

const logoAndBusiness = {
  businessName: label('', 120),
  businessAddress: label('', 300),
  businessPhone: label('', 60),
  logoUrl: z.string().trim().max(1000).default(''),
  showLogo: flag(false),
  logoWidthMm: mm(8, 90, 30),
  logoHeightMm: mm(4, 60, 14),
};

// ---------------------------------------------------------------------------
// A. Thermal invoice / receipt
// ---------------------------------------------------------------------------

const thermalInvoiceSettingsSchema = z
  .object({
    // Page
    paperWidthMm: mm(40, 120, 80),
    contentWidthMm: mm(30, 120, 72),
    marginTopMm: mm(0, 20, 2),
    marginBottomMm: mm(0, 30, 4),
    marginXMm: mm(0, 20, 2),
    // Typography
    fontFamily: fontFamily('mono'),
    fontSizePt: pt(7, 14, 9),
    lineHeight: ratio(1, 2.5, 1.3),
    textColor: color('#000000'),
    background: color('#ffffff'),
    businessNameFontSizePt: pt(9, 24, 13),
    businessNameWeight: weight('800'),
    headerAlign: align('center'),
    // Business header visibility
    ...logoAndBusiness,
    showBusinessName: flag(true),
    showStoreName: flag(true),
    showBusinessAddress: flag(true),
    showBusinessPhone: flag(true),
    // Title
    showTitle: flag(true),
    titleText: label('INVOICE'),
    titleFontSizePt: pt(8, 24, 10),
    titleWeight: weight('700'),
    titleAlign: align('center'),
    titleLetterSpacingPx: ratio(0, 4, 0.5),
    // Sale details
    showInvoiceNumber: flag(true),
    showDate: flag(true),
    showChannel: flag(true),
    showCustomer: flag(true),
    showCustomerPhone: flag(true),
    showCashier: flag(true),
    // Items
    showItems: flag(true),
    itemFontSizePt: pt(7, 14, 9),
    itemWeight: weight('400'),
    // No SKU/variant visibility flags: invoices always print the SKU alone.
    itemsShowQuantity: flag(true),
    itemsShowUnitPrice: flag(true),
    itemsShowDiscount: flag(true),
    itemsShowLineTotal: flag(true),
    // Structure
    sectionSpacingMm: mm(0, 10, 2),
    rowSpacingMm: mm(0, 6, 1),
    dividerStyle: z.enum(['none', 'dashed', 'dotted', 'solid']).default('dashed'),
    dividerWidthMm: mm(0.1, 1, 0.25),
    // Totals
    ...invoiceTotalsVisibility,
    totalsFontSizePt: pt(7, 14, 9),
    totalsBoldGrandTotal: flag(true),
    // Footer
    showFooter: flag(true),
    footerMessage: label('Thank you for shopping with us.', 300),
    footerNote: label('', 300),
    footerFontSizePt: pt(6, 14, 8),
    footerAlign: align('center'),
    // Labels
    labels: z
      .object({
        invoice: label('Invoice'),
        date: label('Date'),
        channel: label('Channel'),
        customer: label('Customer'),
        phone: label('Phone'),
        cashier: label('Cashier'),
        item: label('SKU'),
        quantity: label('Qty'),
        unitPrice: label('Price'),
        lineTotal: label('Total'),
        discount: label('Discount'),
        ...invoiceTotalsLabels,
      })
      .prefault({}),
  })
  .superRefine((value, ctx) => {
    if (value.contentWidthMm > value.paperWidthMm) {
      ctx.addIssue({ code: 'custom', path: ['contentWidthMm'], message: 'Content width cannot exceed the paper width.' });
    }
  });

// ---------------------------------------------------------------------------
// B. Normal invoice (A4 / Letter)
// ---------------------------------------------------------------------------

const normalInvoiceSettingsSchema = z
  .object({
    // Page
    paperSize: z.enum(['A4', 'LETTER']).default('A4'),
    orientation: z.enum(['portrait', 'landscape']).default('portrait'),
    marginTopMm: mm(0, 60, 15),
    marginBottomMm: mm(0, 60, 15),
    marginXMm: mm(0, 60, 15),
    contentWidthPercent: ratio(40, 100, 100),
    // Typography
    fontFamily: fontFamily('sans'),
    fontSizePt: pt(8, 18, 11),
    lineHeight: ratio(1, 2.2, 1.4),
    textColor: color('#111111'),
    mutedColor: color('#555555'),
    background: color('#ffffff'),
    // Business header
    ...logoAndBusiness,
    showLogo: flag(true),
    showBusinessName: flag(true),
    showStoreName: flag(true),
    showBusinessAddress: flag(true),
    showBusinessPhone: flag(true),
    headerAlign: align('left'),
    businessNameFontSizePt: pt(10, 32, 17),
    businessNameWeight: weight('700'),
    headerNote: label('', 300),
    showHeaderNote: flag(false),
    // Title block
    showTitle: flag(true),
    titleText: label('INVOICE'),
    titleFontSizePt: pt(10, 40, 20),
    titleWeight: weight('700'),
    titleAlign: align('right'),
    showInvoiceNumber: flag(true),
    showDate: flag(true),
    showChannel: flag(true),
    // Customer + sale details
    showCustomerSection: flag(true),
    customerHeading: label('Bill to'),
    showCustomerPhone: flag(true),
    showCustomerAltPhone: flag(true),
    showCustomerAddress: flag(true),
    showSaleDetails: flag(true),
    saleDetailsHeading: label('Sale details'),
    showCashier: flag(true),
    showOrderStatus: flag(true),
    showPaymentStatus: flag(true),
    // Items
    showItems: flag(true),
    itemsShowIndex: flag(true),
    itemsShowQuantity: flag(true),
    itemsShowUnitPrice: flag(true),
    itemsShowDiscount: flag(true),
    itemsShowLineTotal: flag(true),
    tableBorderStyle: z.enum(['rows', 'grid', 'none']).default('rows'),
    tableBorderWidthMm: mm(0.1, 1, 0.2),
    tableBorderColor: color('#dddddd'),
    tableRowPaddingMm: mm(0, 6, 2.2),
    repeatTableHeader: flag(true),
    avoidRowSplit: flag(true),
    // Structure
    sectionSpacingMm: mm(0, 20, 5),
    // Totals
    ...invoiceTotalsVisibility,
    totalsWidthPercent: ratio(30, 100, 45),
    totalsFontSizePt: pt(8, 16, 11),
    // Footer
    showFooter: flag(true),
    footerMessage: label('', 300),
    footerNote: label('', 300),
    footerAlign: align('left'),
    footerFontSizePt: pt(6, 14, 9),
    // Labels
    labels: z
      .object({
        invoiceNumber: label('Invoice #'),
        date: label('Date'),
        channel: label('Channel'),
        cashier: label('Cashier'),
        orderStatus: label('Order status'),
        paymentStatus: label('Payment'),
        item: label('SKU'),
        quantity: label('Qty'),
        unitPrice: label('Unit price'),
        discount: label('Discount'),
        lineTotal: label('Total'),
        ...invoiceTotalsLabels,
      })
      .prefault({}),
  })
  .superRefine((value, ctx) => {
    const contentWidthMm = Math.max(1, value.contentWidthPercent / 100);
    if (contentWidthMm <= 0) {
      ctx.addIssue({ code: 'custom', path: ['contentWidthPercent'], message: 'Content width must be positive.' });
    }
  });

// ---------------------------------------------------------------------------
// C. Courier invoice / label
// ---------------------------------------------------------------------------

const courierLabelSettingsSchema = z
  .object({
    // Physical page
    labelWidthMm: mm(40, 300, 100),
    labelHeightMm: mm(30, 300, 50),
    safeMarginMm: mm(0, 10, 2),
    borderWidthMm: mm(0, 2, 0),
    borderColor: color('#000000'),
    // Typography
    fontFamily: fontFamily('sans'),
    fontSizePt: pt(5, 12, 7.5),
    lineHeight: ratio(1, 1.8, 1.12),
    textColor: color('#000000'),
    background: color('#ffffff'),
    // Brand / identity
    brandName: label('', 120),
    showBrand: flag(true),
    brandFontSizePt: pt(6, 20, 9),
    brandWeight: weight('800'),
    brandAlign: align('left'),
    brandLineHeight: ratio(1, 1.8, 1.05),
    brandColor: colorOverride(),
    // Brand image — same field names/semantics as the invoice documents.
    // Shown grayscale (preview and print) inside its configured box with
    // object-fit contain, so aspect ratio is handled without distortion and
    // the layout engine measures the exact configured height.
    logoUrl: z.string().trim().max(1000).default(''),
    showLogo: flag(false),
    logoWidthMm: mm(8, 90, 30),
    logoHeightMm: mm(4, 60, 14),
    logoGrayscale: flag(true),
    // Order + recipient
    showOrderCode: flag(true),
    orderFontSizePt: pt(6, 18, 8),
    orderWeight: weight('800'),
    orderAlign: align('left'),
    orderLineHeight: ratio(1, 1.8, 1.1),
    orderColor: colorOverride(),
    showCustomerName: flag(true),
    customerFontSizePt: pt(5, 14, 7.5),
    customerWeight: weight('700'),
    customerAlign: align('left'),
    customerColor: colorOverride(),
    customerTopGapMm: mm(0, 6, 1.2),
    showPhone: flag(true),
    phoneFontSizePt: pt(5, 14, 7.5),
    phoneWeight: weight('400'),
    phoneAlign: align('left'),
    phoneColor: colorOverride(),
    showAddress: flag(true),
    addressFontSizePt: pt(5, 14, 7.5),
    addressWeight: weight('400'),
    addressAlign: align('left'),
    addressLineHeight: ratio(1, 1.8, 1.08),
    addressColor: colorOverride(),
    // Dates: Booked stays under the order code; Printed is the bottom-right
    // footer (independent block, reserved in the physical geometry).
    showBookedAt: flag(true),
    bookedLabel: label('Booked'),
    bookedFontSizePt: pt(5, 12, 6.5),
    bookedWeight: weight('400'),
    datesLineHeight: ratio(1, 1.8, 1.15),
    showPrintedOn: flag(true),
    printedLabel: label('Printed'),
    printedOnFontSizePt: pt(5, 12, 6.5),
    printedOnWeight: weight('400'),
    printedOnLineHeight: ratio(1, 1.8, 1.15),
    printedOnColor: colorOverride(),
    // Courier + consignment
    showCourierName: flag(true),
    courierNameWeight: weight('700'),
    courierNameAlign: align('left'),
    courierNameColor: colorOverride(),
    showConsignment: flag(true),
    consignmentFontSizePt: pt(5, 14, 7),
    consignmentWeight: weight('800'),
    consignmentAlign: align('left'),
    consignmentLineHeight: ratio(1, 1.8, 1.05),
    consignmentColor: colorOverride(),
    showPageIndicator: flag(true),
    pageIndicatorFormat: z.enum(['fraction', 'page-n']).default('fraction'),
    // Barcode
    showBarcode: flag(true),
    barcodeHeightMm: mm(6, 40, 8),
    barcodePosition: z.enum(['right', 'bottom']).default('right'),
    barcodeMarginMm: mm(0, 6, 0.35),
    barcodeQuietZoneMm: mm(2, 8, 2.5),
    barcodeShowValue: flag(false),
    barcodeValueWeight: weight('400'),
    // COD block
    showCod: flag(true),
    codLabel: label('COD'),
    prepaidLabel: label('Prepaid'),
    codFontSizePt: pt(6, 20, 10),
    codWeight: weight('800'),
    codColor: colorOverride(),
    // Items
    showItems: flag(true),
    itemsHeading: label('ITEMS'),
    itemsFontSizePt: pt(5, 12, 7),
    itemsWeight: weight('400'),
    itemsHeadingFontSizePt: pt(4, 12, 6),
    itemsHeadingWeight: weight('800'),
    itemsHeadingAlign: align('left'),
    itemsHeadingLineHeight: ratio(1, 1.8, 1.15),
    itemsHeadingColor: colorOverride(),
    itemsTopGapMm: mm(0, 6, 0.6),
    itemsHeadingGapMm: mm(0, 4, 0.5),
    // Item table columns + borders. Numeric columns stay right-aligned;
    // headings are text settings rendered right-aligned for numeric columns.
    skuHeading: label('SKU', 20),
    priceHeading: label('PRICE', 20),
    qtyHeading: label('QTY', 20),
    totalHeading: label('TOTAL PRICE', 20),
    columnHeadingWeight: weight('800'),
    skuColumnWeight: ratio(0.4, 4, 1),
    priceColumnWeight: ratio(0.1, 1.2, 0.2),
    quantityColumnWeight: ratio(0.05, 0.8, 0.1),
    totalColumnWeight: ratio(0.1, 1.5, 0.26),
    tableBorderStyle: z.enum(['none', 'horizontal', 'full']).default('horizontal'),
    tableBorderWidthMm: mm(0, 1, 0.2),
    tableBorderColor: color('#000000'),
    // Structure. (The former headerRatioPercent share was removed: the header
    // is sized by its measured content, so previously saved settings carrying
    // the field still parse — unknown keys are stripped — and simply stop
    // reserving blank space above the items.)
    sectionSpacingMm: mm(0, 6, 0.6),
  })
  .superRefine((value, ctx) => {
    const innerWidth = value.labelWidthMm - value.safeMarginMm * 2;
    if (innerWidth < 30) {
      ctx.addIssue({ code: 'custom', path: ['safeMarginMm'], message: 'Safe margins leave less than 30 mm of printable width.' });
    }
    if (value.labelHeightMm - value.safeMarginMm * 2 < 20) {
      ctx.addIssue({ code: 'custom', path: ['labelHeightMm'], message: 'Safe margins leave less than 20 mm of printable height.' });
    }
    if (value.showBarcode) {
      const barcodeArea = value.barcodePosition === 'right' ? innerWidth / 2 : innerWidth;
      if (barcodeArea < 25) {
        const alternative = value.barcodePosition === 'right'
          ? ' Put the barcode at the bottom of the label or widen the label.'
          : ' Widen the label.';
        ctx.addIssue({
          code: 'custom',
          path: ['barcodePosition'],
          message: `The barcode needs at least 25 mm of width to stay scannable.${alternative}`,
        });
      }
      if (value.barcodeHeightMm < 6) {
        ctx.addIssue({ code: 'custom', path: ['barcodeHeightMm'], message: 'A Code 128 barcode needs at least 6 mm of bar height.' });
      }
      if (value.barcodeQuietZoneMm < 2) {
        ctx.addIssue({ code: 'custom', path: ['barcodeQuietZoneMm'], message: 'Keep at least a 2 mm quiet zone around the barcode.' });
      }
    }
  });

// ---------------------------------------------------------------------------
// D. Product price tag / barcode label
// ---------------------------------------------------------------------------

const priceTagSettingsSchema = z
  .object({
    // Label
    labelWidthMm: mm(20, 200, 50),
    labelHeightMm: mm(10, 150, 25),
    marginXmm: mm(0, 20, 2),
    marginYmm: mm(0, 20, 1.5),
    borderWidthMm: mm(0, 2, 0),
    borderColor: color('#000000'),
    // Typography + colour
    fontFamily: fontFamily('sans'),
    textColor: color('#000000'),
    background: color('#ffffff'),
    align: align('center'),
    // Contents
    showSku: flag(true),
    skuFontSizePt: pt(4, 24, 7),
    skuWeight: weight('700'),
    showProductName: flag(false),
    productNameFontSizePt: pt(4, 18, 6),
    showVariant: flag(false),
    variantFontSizePt: pt(4, 18, 6),
    showPrice: flag(true),
    priceFontSizePt: pt(6, 36, 10),
    priceWeight: weight('700'),
    pricePrefix: label('', 12),
    showBarcode: flag(true),
    barcodeHeightMm: mm(6, 40, 10),
    barcodeShowNumber: flag(true),
    barcodeNumberFontSizePt: pt(4, 18, 7),
    // Sheet / roll layout
    layoutMode: z.enum(['sheet', 'roll']).default('sheet'),
    pageOrientation: z.enum(['portrait', 'landscape']).default('portrait'),
    pageWidthMm: mm(20, 500, 210),
    pageHeightMm: mm(20, 500, 297),
    labelsPerRow: z.coerce.number().int().min(1).max(20).default(3),
    labelsPerColumn: z.coerce.number().int().min(1).max(50).default(8),
    labelGapMm: mm(0, 30, 2),
    sheetMarginXMm: mm(0, 40, 8),
    sheetMarginYMm: mm(0, 40, 8),
  })
  .superRefine((value, ctx) => {
    if (value.layoutMode !== 'sheet') return;
    const usableWidth = value.pageWidthMm - value.sheetMarginXMm * 2;
    const neededWidth = value.labelsPerRow * value.labelWidthMm + (value.labelsPerRow - 1) * value.labelGapMm;
    if (neededWidth > usableWidth + 0.01) {
      ctx.addIssue({
        code: 'custom',
        path: ['labelsPerRow'],
        message: `${value.labelsPerRow} labels per row need ${neededWidth.toFixed(1)} mm but the page leaves ${usableWidth.toFixed(1)} mm.`,
      });
    }
    const usableHeight = value.pageHeightMm - value.sheetMarginYMm * 2;
    const neededHeight = value.labelsPerColumn * value.labelHeightMm + (value.labelsPerColumn - 1) * value.labelGapMm;
    if (neededHeight > usableHeight + 0.01) {
      ctx.addIssue({
        code: 'custom',
        path: ['labelsPerColumn'],
        message: `${value.labelsPerColumn} labels per column need ${neededHeight.toFixed(1)} mm but the page leaves ${usableHeight.toFixed(1)} mm.`,
      });
    }
  });

// ---------------------------------------------------------------------------
// E. Rack label — one centered text row per label
// ---------------------------------------------------------------------------

const rackLabelSettingsSchema = z
  .object({
    ...labelSheetFields,
    // Exactly one formatted row per label. The content (the rack number) is
    // decided by the printing page, never here.
    row: textRowSchema({ fontSizePt: 10, weight: '700' }),
  })
  .superRefine(refineLabelSheetFit);

// ---------------------------------------------------------------------------
// F. Variant label — three independently formatted text rows (2 and 3 optional)
// ---------------------------------------------------------------------------

const variantLabelSettingsSchema = z
  .object({
    ...labelSheetFields,
    // Three rows, each formatted independently. Which attribute values fill
    // them — and whether the optional rows 2/3 are used at all — is decided
    // by the printing page, never here. Omitted rows print nothing and take
    // no space; `row3` carries a default so settings saved before it existed
    // keep parsing.
    row1: textRowSchema({ fontSizePt: 7, weight: '700' }),
    row2: textRowSchema({ fontSizePt: 12, weight: '400' }),
    row3: textRowSchema({ fontSizePt: 12, weight: '400' }),
    // Vertical spacing between the printed rows, in millimetres, so physical
    // layouts are configurable predictably. Zero keeps the rows stacked.
    rowSpacing12Mm: mm(0, 20, 0),
    rowSpacing23Mm: mm(0, 20, 0),
  })
  .superRefine(refineLabelSheetFit);

// ---------------------------------------------------------------------------
// The whole printing configuration
// ---------------------------------------------------------------------------

export const printingSettingsSchema = z.object({
  thermalInvoice: thermalInvoiceSettingsSchema,
  normalInvoice: normalInvoiceSettingsSchema,
  courierLabel: courierLabelSettingsSchema,
  priceTag: priceTagSettingsSchema,
  rackLabel: rackLabelSettingsSchema,
  variantLabel: variantLabelSettingsSchema,
});

export type ThermalInvoiceSettings = z.infer<typeof thermalInvoiceSettingsSchema>;
export type NormalInvoiceSettings = z.infer<typeof normalInvoiceSettingsSchema>;
export type CourierLabelSettings = z.infer<typeof courierLabelSettingsSchema>;
export type PriceTagDocumentSettings = z.infer<typeof priceTagSettingsSchema>;
export type RackLabelDocumentSettings = z.infer<typeof rackLabelSettingsSchema>;
export type VariantLabelDocumentSettings = z.infer<typeof variantLabelSettingsSchema>;
export type PrintingSettings = z.infer<typeof printingSettingsSchema>;

export type PrintDocumentSettingsMap = {
  'thermal-invoice': ThermalInvoiceSettings;
  'normal-invoice': NormalInvoiceSettings;
  'courier-label': CourierLabelSettings;
  'price-tag': PriceTagDocumentSettings;
  'rack-label': RackLabelDocumentSettings;
  'variant-label': VariantLabelDocumentSettings;
};

export const printDocumentSchemas = {
  'thermal-invoice': thermalInvoiceSettingsSchema,
  'normal-invoice': normalInvoiceSettingsSchema,
  'courier-label': courierLabelSettingsSchema,
  'price-tag': priceTagSettingsSchema,
  'rack-label': rackLabelSettingsSchema,
  'variant-label': variantLabelSettingsSchema,
} as const;

/** Storage key of each document inside `PrintingSettings`. */
export const PRINT_SETTINGS_KEYS: Record<PrintDocumentId, keyof PrintingSettings> = {
  'thermal-invoice': 'thermalInvoice',
  'normal-invoice': 'normalInvoice',
  'courier-label': 'courierLabel',
  'price-tag': 'priceTag',
  'rack-label': 'rackLabel',
  'variant-label': 'variantLabel',
};

export const DEFAULT_PRINTING_SETTINGS: PrintingSettings = printingSettingsSchema.parse({
  thermalInvoice: {},
  normalInvoice: {},
  courierLabel: {},
  priceTag: {},
  rackLabel: {},
  variantLabel: {},
});

/** Defaults for one document, so “reset” can never touch the others. */
export function defaultPrintDocumentSettings<Id extends PrintDocumentId>(document: Id): PrintDocumentSettingsMap[Id] {
  // A fresh copy: callers treat the result as their own draft and may mutate it.
  return structuredClone(
    DEFAULT_PRINTING_SETTINGS[PRINT_SETTINGS_KEYS[document]],
  ) as PrintDocumentSettingsMap[Id];
}

/** Reads one document out of a whole `PrintingSettings` object. */
export function getPrintDocument<Id extends PrintDocumentId>(
  settings: PrintingSettings,
  document: Id,
): PrintDocumentSettingsMap[Id] {
  return settings[PRINT_SETTINGS_KEYS[document]] as PrintDocumentSettingsMap[Id];
}

/**
 * Parses one document independently. A corrupt or partial value for one
 * document must not reset the others, and must never throw while a print page
 * is rendering: the schema fills missing fields and falls back to defaults.
 */
export function parsePrintDocumentSettings<Id extends PrintDocumentId>(
  document: Id,
  value: unknown,
): PrintDocumentSettingsMap[Id] {
  const parsed = printDocumentSchemas[document].safeParse(value ?? {});
  return (parsed.success ? parsed.data : defaultPrintDocumentSettings(document)) as PrintDocumentSettingsMap[Id];
}

export function parsePrintingSettings(value: unknown): PrintingSettings {
  const source = value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  return {
    thermalInvoice: parsePrintDocumentSettings('thermal-invoice', source.thermalInvoice),
    normalInvoice: parsePrintDocumentSettings('normal-invoice', source.normalInvoice),
    courierLabel: parsePrintDocumentSettings('courier-label', source.courierLabel),
    priceTag: parsePrintDocumentSettings('price-tag', source.priceTag),
    rackLabel: parsePrintDocumentSettings('rack-label', source.rackLabel),
    variantLabel: parsePrintDocumentSettings('variant-label', source.variantLabel),
  };
}

/** Merges one saved document into the rest without rewriting its siblings. */
export function mergePrintDocument<Id extends PrintDocumentId>(
  current: PrintingSettings,
  document: Id,
  settings: PrintDocumentSettingsMap[Id],
): PrintingSettings {
  return { ...current, [PRINT_SETTINGS_KEYS[document]]: settings };
}

/**
 * Maps the legacy `pos.invoice_settings` + `pos.price_tag_settings` records into
 * the per-document configuration. Values that existed before keep their meaning;
 * anything new takes its default. Invalid legacy objects simply fall back.
 */
export function printingSettingsFromLegacy(invoiceLegacy: unknown, priceTagLegacy: unknown): PrintingSettings {
  const legacyInvoice = legacyInvoiceShape(invoiceLegacy);
  const legacyTag = legacyTagShape(priceTagLegacy);

  const thermal = parsePrintDocumentSettings('thermal-invoice', {
    paperWidthMm: legacyInvoice.thermalPaperWidthMm,
    contentWidthMm: legacyInvoice.thermalContentWidthMm,
    marginTopMm: legacyInvoice.thermalMarginTopMm,
    marginBottomMm: legacyInvoice.thermalMarginBottomMm,
    marginXMm: legacyInvoice.thermalMarginXmm,
    fontSizePt: legacyInvoice.thermalFontSizePt,
    lineHeight: legacyInvoice.thermalLineSpacing,
    businessNameFontSizePt: legacyInvoice.thermalBusinessNameFontSizePt,
    titleFontSizePt: legacyInvoice.thermalTitleFontSizePt,
    itemFontSizePt: legacyInvoice.thermalLineItemFontSizePt,
    showLogo: legacyInvoice.thermalShowLogo,
    businessName: legacyInvoice.businessName,
    businessAddress: legacyInvoice.businessAddress,
    businessPhone: legacyInvoice.businessPhone,
    logoUrl: legacyInvoice.logoUrl,
    footerMessage: legacyInvoice.footerMessage,
    footerNote: legacyInvoice.footerNote,
  });

  const normal = parsePrintDocumentSettings('normal-invoice', {
    paperSize: legacyInvoice.normalPaperSize,
    orientation: legacyInvoice.normalOrientation,
    marginTopMm: legacyInvoice.normalMarginTopMm,
    marginBottomMm: legacyInvoice.normalMarginBottomMm,
    marginXMm: legacyInvoice.normalMarginXmm,
    fontSizePt: legacyInvoice.normalFontSizePt,
    showLogo: legacyInvoice.normalShowLogo,
    headerNote: legacyInvoice.normalHeaderNote,
    showHeaderNote: legacyInvoice.normalHeaderNote.trim().length > 0,
    footerMessage: legacyInvoice.footerMessage,
    footerNote: legacyInvoice.normalFooterNote || legacyInvoice.footerNote,
    businessName: legacyInvoice.businessName,
    businessAddress: legacyInvoice.businessAddress,
    businessPhone: legacyInvoice.businessPhone,
    logoUrl: legacyInvoice.logoUrl,
  });

  const courier = parsePrintDocumentSettings('courier-label', {
    labelWidthMm: legacyInvoice.courierLabelWidthMm,
    labelHeightMm: legacyInvoice.courierLabelHeightMm,
    brandName: legacyInvoice.businessName,
  });

  const priceTag = parsePrintDocumentSettings('price-tag', {
    labelWidthMm: legacyTag.labelWidthMm,
    labelHeightMm: legacyTag.labelHeightMm,
    barcodeHeightMm: legacyTag.barcodeHeightMm,
    skuFontSizePt: legacyTag.skuFontSizePt,
    priceFontSizePt: legacyTag.priceFontSizePt,
    barcodeNumberFontSizePt: legacyTag.barcodeNumberFontSizePt,
    marginXmm: legacyTag.marginXmm,
    marginYmm: legacyTag.marginYmm,
    labelGapMm: legacyTag.labelGapMm,
    layoutMode: legacyTag.layoutMode,
    pageOrientation: legacyTag.pageOrientation,
    pageWidthMm: legacyTag.pageWidthMm,
    pageHeightMm: legacyTag.pageHeightMm,
    labelsPerRow: legacyTag.labelsPerRow,
    labelsPerColumn: legacyTag.labelsPerColumn,
  });

  return {
    thermalInvoice: thermal,
    normalInvoice: normal,
    courierLabel: courier,
    priceTag,
    // The text-row documents post-date the legacy records: they always start
    // from their defaults (parse fills them in).
    rackLabel: parsePrintDocumentSettings('rack-label', undefined),
    variantLabel: parsePrintDocumentSettings('variant-label', undefined),
  };
}

/** Defensive read of the legacy invoice record: unknown shapes never throw. */
function legacyInvoiceShape(value: unknown) {
  const source = value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  const num = (key: string, fallback: number) => {
    const raw = source[key];
    const parsed = typeof raw === 'string' ? Number(raw) : raw;
    return typeof parsed === 'number' && Number.isFinite(parsed) ? parsed : fallback;
  };
  const str = (key: string, fallback: string) => (typeof source[key] === 'string' ? (source[key] as string) : fallback);
  const bool = (key: string, fallback: boolean) => (typeof source[key] === 'boolean' ? (source[key] as boolean) : fallback);
  const oneOf = <T extends string>(key: string, allowed: readonly T[], fallback: T): T => {
    const value = source[key];
    return typeof value === 'string' && (allowed as readonly string[]).includes(value) ? (value as T) : fallback;
  };
  return {
    businessName: str('businessName', ''),
    businessAddress: str('businessAddress', ''),
    businessPhone: str('businessPhone', ''),
    logoUrl: str('logoUrl', ''),
    footerMessage: str('footerMessage', 'Thank you for shopping with us.'),
    footerNote: str('footerNote', ''),
    thermalPaperWidthMm: num('thermalPaperWidthMm', 80),
    thermalContentWidthMm: num('thermalContentWidthMm', 72),
    thermalFontSizePt: num('thermalFontSizePt', 9),
    thermalBusinessNameFontSizePt: num('thermalBusinessNameFontSizePt', 13),
    thermalTitleFontSizePt: num('thermalTitleFontSizePt', 10),
    thermalLineItemFontSizePt: num('thermalLineItemFontSizePt', 9),
    thermalMarginTopMm: num('thermalMarginTopMm', 2),
    thermalMarginBottomMm: num('thermalMarginBottomMm', 4),
    thermalMarginXmm: num('thermalMarginXmm', 2),
    thermalLineSpacing: num('thermalLineSpacing', 1.3),
    thermalShowLogo: bool('thermalShowLogo', false),
    courierLabelWidthMm: num('courierLabelWidthMm', 100),
    courierLabelHeightMm: num('courierLabelHeightMm', 50),
    normalPaperSize: oneOf('normalPaperSize', ['A4', 'LETTER'] as const, 'A4'),
    normalOrientation: oneOf('normalOrientation', ['portrait', 'landscape'] as const, 'portrait'),
    normalMarginTopMm: num('normalMarginTopMm', 15),
    normalMarginBottomMm: num('normalMarginBottomMm', 15),
    normalMarginXmm: num('normalMarginXmm', 15),
    normalFontSizePt: num('normalFontSizePt', 11),
    normalShowLogo: bool('normalShowLogo', true),
    normalHeaderNote: str('normalHeaderNote', ''),
    normalFooterNote: str('normalFooterNote', ''),
  };
}

function legacyTagShape(value: unknown) {
  const source = value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  const num = (key: string, fallback: number) => {
    const raw = source[key];
    const parsed = typeof raw === 'string' ? Number(raw) : raw;
    return typeof parsed === 'number' && Number.isFinite(parsed) ? parsed : fallback;
  };
  const oneOf = <T extends string>(key: string, allowed: readonly T[], fallback: T): T => {
    const value = source[key];
    return typeof value === 'string' && (allowed as readonly string[]).includes(value) ? (value as T) : fallback;
  };
  return {
    labelWidthMm: num('labelWidthMm', 50),
    labelHeightMm: num('labelHeightMm', 25),
    barcodeHeightMm: num('barcodeHeightMm', 10),
    skuFontSizePt: num('skuFontSizePt', 7),
    priceFontSizePt: num('priceFontSizePt', 10),
    barcodeNumberFontSizePt: num('barcodeNumberFontSizePt', 7),
    marginXmm: num('marginXmm', 2),
    marginYmm: num('marginYmm', 1.5),
    labelGapMm: num('labelGapMm', 2),
    layoutMode: oneOf('layoutMode', ['sheet', 'roll'] as const, 'sheet'),
    pageOrientation: oneOf('pageOrientation', ['portrait', 'landscape'] as const, 'portrait'),
    pageWidthMm: num('pageWidthMm', 210),
    pageHeightMm: num('pageHeightMm', 297),
    labelsPerRow: Math.round(num('labelsPerRow', 3)),
    labelsPerColumn: Math.round(num('labelsPerColumn', 8)),
  };
}

/**
 * Client-side summary of schema issues, used by the customization workspace to
 * refuse an invalid save *before* it reaches the server (the server runs the
 * same schema, so both sides reject exactly the same values).
 */
export function formatPrintSettingsIssues(error: {
  issues: readonly { path: readonly PropertyKey[]; message: string }[];
}): string {
  const issues = error.issues;
  if (issues.length === 0) return 'The printing settings are not valid.';
  const shown = issues
    .slice(0, 3)
    .map((issue) => {
      const path = issue.path.map(String).join('.');
      return path ? `${path}: ${issue.message}` : issue.message;
    })
    .join('; ');
  const extra = issues.length > 3 ? ` (+${issues.length - 3} more)` : '';
  return `Invalid printing settings — ${shown}${extra}`;
}

/** Input for saving exactly one document's configuration. */
export const savePrintDocumentSettingsSchema = z.discriminatedUnion('document', [
  z.object({ document: z.literal('thermal-invoice'), settings: printDocumentSchemas['thermal-invoice'] }),
  z.object({ document: z.literal('normal-invoice'), settings: printDocumentSchemas['normal-invoice'] }),
  z.object({ document: z.literal('courier-label'), settings: printDocumentSchemas['courier-label'] }),
  z.object({ document: z.literal('price-tag'), settings: printDocumentSchemas['price-tag'] }),
  z.object({ document: z.literal('rack-label'), settings: printDocumentSchemas['rack-label'] }),
  z.object({ document: z.literal('variant-label'), settings: printDocumentSchemas['variant-label'] }),
]);

export const resetPrintDocumentSettingsSchema = z.object({ document: z.enum(PRINT_DOCUMENTS) });
