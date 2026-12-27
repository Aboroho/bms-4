/**
 * Courier label geometry, item fitting and pagination.
 *
 * This module is the SINGLE source of truth for the physical label. The
 * layout engine and the rendered document consume the same numbers from the
 * same functions — there is deliberately no second approximate calculation
 * anywhere. All measurements are millimetres; text widths are millimetre-box
 * inputs measured by the caller with the CONFIGURED font family.
 *
 * Every line item prints on its own row with the columns
 * `SKU | PRICE | QTY | TOTAL PRICE`. PRICE is the historical unit selling
 * price stored on the order line and TOTAL PRICE the historical line total —
 * never a current catalogue price. Every displayed monetary amount on the
 * label (unit price, line total, COD) is formatted as a whole integer for
 * print without changing any stored value or business calculation.
 */

import { ROUND_HALF_UP, dec } from '@/lib/money';
import { formatDate } from '@/lib/dates';
import type { CourierLabelSettings } from '@/features/pos/schemas/printing-settings.schema';

export type CourierLabelItem = {
  sku: string;
  quantity: number;
  /** Historical unit selling price stored on the order line (e.g. "900.00"). */
  unitPrice: string;
  /** Historical line total stored on the order line. */
  lineTotal: string;
};

export type CourierLabelLayout = {
  pages: CourierLabelItem[][];
  fontSizePt: number;
  maxLines: number;
  /** True when even a single item row is taller than the items area. */
  itemOverflow: boolean;
};

/*
 * Item font range — aligned with the settings schema (`itemsFontSizePt`
 * 5–12 pt, default 7) and the settings control. The layout engine prefers the
 * CONFIGURED size, steps down only as far as the readable minimum when that
 * is what makes the table fit one page, and otherwise continues onto another
 * label page. These constants are the only font bounds in the pipeline.
 */
export const COURIER_LABEL_MIN_FONT_PT = 5;
export const COURIER_LABEL_MAX_FONT_PT = 12;
export const COURIER_LABEL_FONT_STEP_PT = 0.5;
export const COURIER_LABEL_LINE_HEIGHT = 1.15;
/** Gap between item-table rows (and the header row), matching the renderer. */
export const COURIER_LABEL_ROW_GAP_MM = 0.2;
/** Gap between item-table columns, matching the renderer's grid. */
export const COURIER_LABEL_COLUMN_GAP_MM = 1.5;
/**
 * Horizontal inset inside every item-table cell (mm), applied to BOTH sides
 * of EVERY cell — header and body alike. The insets of two neighbouring
 * cells sum to the inter-column gap above, and the first/last columns carry
 * the same inset at the table edges, so no text ever touches a border or
 * the table edge in any border style.
 */
export const COURIER_LABEL_CELL_INSET_MM = COURIER_LABEL_COLUMN_GAP_MM / 2;
/** Header column gap when the barcode sits at the right of the recipient. */
export const COURIER_LABEL_HEADER_COLUMN_GAP_MM = 2;
/** Top spacing before the customer name on the recipient block (mm). */
export const COURIER_LABEL_CUSTOMER_GAP_MM = 1.2;
/** Gap between the ITEMS heading and the first table row (mm). */
export const COURIER_LABEL_ITEMS_HEADING_GAP_MM = 0.5;
/** Line height used for the ITEMS heading, fixed so its height is exact. */
export const COURIER_LABEL_ITEMS_HEADING_LINE_HEIGHT = 1.15;
/** Readable minimum for any small print text line (dates, page indicator). */
export const COURIER_LABEL_SMALL_TEXT_MIN_PT = 5;

/** Column headings of the item table, in printing order. */
export const COURIER_LABEL_COLUMNS = ['SKU', 'PRICE', 'QTY', 'TOTAL PRICE'] as const;

/**
 * Share of the item-table width each column receives, as `fr` weights over
 * the full width (padding insets included). The renderer's `<colgroup>`
 * percentages and the wrapping/pagination measurements both derive from
 * THESE numbers, so measured and rendered column widths cannot drift.
 */
export const COURIER_LABEL_COLUMN_WEIGHTS = { sku: 1, price: 0.2, quantity: 0.1, total: 0.26 } as const;
const COLUMN_WEIGHT_SUM =
  COURIER_LABEL_COLUMN_WEIGHTS.sku +
  COURIER_LABEL_COLUMN_WEIGHTS.price +
  COURIER_LABEL_COLUMN_WEIGHTS.quantity +
  COURIER_LABEL_COLUMN_WEIGHTS.total;

export type CourierLabelColumnWeights = { sku: number; price: number; quantity: number; total: number };

/** The configured column weights as the shared weights shape. */
export function courierLabelSettingsColumnWeights(
  settings: Pick<CourierLabelSettings, 'skuColumnWeight' | 'priceColumnWeight' | 'quantityColumnWeight' | 'totalColumnWeight'>,
): CourierLabelColumnWeights {
  return {
    sku: settings.skuColumnWeight,
    price: settings.priceColumnWeight,
    quantity: settings.quantityColumnWeight,
    total: settings.totalColumnWeight,
  };
}

/**
 * Full column widths in px for a given table width — shared with the
 * renderer. `widthPx` is the FULL table width: the configured weights split
 * it completely (padding insets included, `box-sizing: border-box`), so the
 * widths sum to exactly `widthPx` and the renderer's `<colgroup>`
 * percentages total exactly 100%. The weights default to the historical
 * constants when not configured.
 */
export function courierLabelColumnWidths(
  widthPx: number,
  weights: CourierLabelColumnWeights = COURIER_LABEL_COLUMN_WEIGHTS,
): { sku: number; price: number; quantity: number; total: number } {
  const available = Math.max(1, widthPx);
  const sum = weights.sku + weights.price + weights.quantity + weights.total;
  const safeSum = sum > 0 ? sum : COLUMN_WEIGHT_SUM;
  const effective = sum > 0 ? weights : COURIER_LABEL_COLUMN_WEIGHTS;
  return {
    sku: (available * effective.sku) / safeSum,
    price: (available * effective.price) / safeSum,
    quantity: (available * effective.quantity) / safeSum,
    total: (available * effective.total) / safeSum,
  };
}

/** One cell's horizontal inset in px at CSS density (96 px/inch). */
export function courierLabelCellInsetPx(): number {
  return (COURIER_LABEL_CELL_INSET_MM / 25.4) * 96;
}

/**
 * Usable TEXT width of each column: the full column width minus both cell
 * insets. This — not the full column width — is what SKU wrapping and
 * pagination must measure against, because it is the width the renderer
 * actually leaves for glyphs.
 */
export function courierLabelColumnTextWidths(
  widthPx: number,
  weights: CourierLabelColumnWeights = COURIER_LABEL_COLUMN_WEIGHTS,
): { sku: number; price: number; quantity: number; total: number } {
  const full = courierLabelColumnWidths(widthPx, weights);
  const insets = 2 * courierLabelCellInsetPx();
  const text = (columnWidth: number) => Math.max(1, columnWidth - insets);
  return { sku: text(full.sku), price: text(full.price), quantity: text(full.quantity), total: text(full.total) };
}

/**
 * `<colgroup>` percentages for the fixed-layout table. Derived from the same
 * full widths (`box-sizing: border-box` keeps padding inside them) with the
 * final column absorbing the rounding remainder, so they total exactly 100%
 * instead of leaving leftover width for the browser to distribute.
 */
export function courierLabelColumnPercents(
  widthPx: number,
  weights: CourierLabelColumnWeights = COURIER_LABEL_COLUMN_WEIGHTS,
): { sku: number; price: number; quantity: number; total: number } {
  const full = courierLabelColumnWidths(widthPx, weights);
  const totalWidth = Math.max(1, widthPx);
  const sku = (full.sku / totalWidth) * 100;
  const price = (full.price / totalWidth) * 100;
  const quantity = (full.quantity / totalWidth) * 100;
  const total = 100 - sku - price - quantity;
  return { sku, price, quantity, total };
}

/**
 * Whole-integer display formatting for printed money. Rounds half-up to the
 * nearest integer (display only — stored amounts and business calculations
 * are untouched) and groups thousands, e.g. "1250.00" → "1,250".
 */
export function formatWholeAmount(value: string | number | { toString(): string } | null | undefined): string {
  return dec(value == null || value === '' ? '0' : String(value))
    .toDecimalPlaces(0, ROUND_HALF_UP)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

/** The printed, whole-integer taka form used on the label: "৳ 1,250". */
export function formatWholeTaka(value: string | number | { toString(): string } | null | undefined): string {
  return `৳ ${formatWholeAmount(value)}`;
}

/**
 * One item's printed cells, in column order: SKU, PRICE, QTY, TOTAL PRICE.
 * Monetary cells carry the ৳ sign like the COD amount does; the amounts
 * themselves stay the stored historical values, whole-rounded for print.
 */
export function courierLabelItemCells(item: CourierLabelItem): { sku: string; price: string; quantity: string; total: string } {
  return {
    sku: item.sku,
    price: formatWholeTaka(item.unitPrice),
    quantity: String(item.quantity),
    total: formatWholeTaka(item.lineTotal),
  };
}

/* -------------------------------------------------------------------------- */
/* Shared physical geometry                                                    */
/* -------------------------------------------------------------------------- */

/** The settings fields the physical geometry depends on. */
export type CourierLabelGeometrySettings = Pick<
  CourierLabelSettings,
  | 'labelWidthMm' | 'labelHeightMm' | 'safeMarginMm' | 'borderWidthMm'
  | 'sectionSpacingMm' | 'lineHeight' | 'fontSizePt'
  | 'showBarcode' | 'barcodePosition' | 'barcodeHeightMm' | 'barcodeMarginMm' | 'barcodeShowValue'
  | 'barcodeQuietZoneMm' | 'consignmentFontSizePt' | 'showItems' | 'itemsHeadingFontSizePt'
  | 'itemsTopGapMm' | 'itemsHeadingGapMm' | 'itemsHeadingLineHeight'
  | 'showPrintedOn' | 'printedOnFontSizePt' | 'printedOnLineHeight'
  | 'showLogo' | 'logoUrl' | 'logoWidthMm' | 'logoHeightMm'
  | 'skuColumnWeight' | 'priceColumnWeight' | 'quantityColumnWeight' | 'totalColumnWeight'
  | 'tableBorderStyle' | 'tableBorderWidthMm'
  | 'skuHeading' | 'priceHeading' | 'qtyHeading' | 'totalHeading'
>;

/** Top gap reserved above the printed-on footer line (mm). */
export const COURIER_LABEL_PRINTED_FOOTER_GAP_MM = 0.8;

/**
 * Height of the printed-on footer block at the physical bottom of the label
 * (top gap + one text line). Zero when the footer is hidden. Every fitting
 * calculation subtracts this, so the footer can never push items off-page.
 */
export function courierLabelPrintedFooterMm(
  settings: Pick<CourierLabelGeometrySettings, 'showPrintedOn' | 'printedOnFontSizePt' | 'printedOnLineHeight'>,
): number {
  if (!settings.showPrintedOn) return 0;
  return COURIER_LABEL_PRINTED_FOOTER_GAP_MM + courierLabelItemLineHeightMm(settings.printedOnFontSizePt, settings.printedOnLineHeight);
}

/** Height the brand image block occupies (0 when hidden or no URL). */
export function courierLabelLogoBlockMm(
  settings: Pick<CourierLabelGeometrySettings, 'showLogo' | 'logoUrl' | 'logoHeightMm'>,
): number {
  if (!settings.showLogo || !settings.logoUrl.trim()) return 0;
  return settings.logoHeightMm;
}

/** Extra per-row height the horizontal/full table borders add (mm). */
export function courierLabelTableBorderExtraMm(
  settings: Pick<CourierLabelGeometrySettings, 'tableBorderStyle' | 'tableBorderWidthMm'>,
): number {
  return settings.tableBorderStyle === 'none' ? 0 : settings.tableBorderWidthMm;
}

export type CourierLabelGeometry = {
  /** Content box inside the safe margins AND the border (border-box). */
  contentWidthMm: number;
  contentHeightMm: number;
  /**
   * Minimum header height reserved by geometry alone: always 0. The header
   * is sized by its measured content (`measureCourierLabelHeader`), never by
   * a percentage of the label — reserving a fixed share (the old 60%) left
   * the item list starting halfway down short labels. Kept on the geometry
   * so every consumer reads the same "no forced minimum" value.
   */
  headerHeightMm: number;
  /** True only when the barcode is ENABLED and positioned right. */
  twoColumnHeader: boolean;
  /** Text width of the recipient column (full width unless two-column). */
  recipientColumnWidthMm: number;
  /** Text width of the courier column when two-column (0 when stacked). */
  courierColumnWidthMm: number;
  /**
   * Vertical space the bottom barcode block consumes between the header and
   * the items — margin + bar height + the optional value line. Zero when the
   * barcode is disabled or positioned right. Pagination MUST subtract this.
   */
  bottomBarcodeBlockMm: number;
  /** Height of the ITEMS heading block (top gap + heading + gap). */
  itemsHeadingBlockMm: number;
  /** Printable width for the barcode bars, excluding both quiet zones. */
  barcodeAreaWidthMm: number;
  /** Height reserved for the printed-on footer at the physical bottom. */
  printedOnFooterMm: number;
  /** Height the brand image block occupies in the recipient column. */
  logoBlockMm: number;
};

/** Height of the optional value line under a bottom barcode (mm). */
export function courierLabelBarcodeValueLineMm(settings: Pick<CourierLabelGeometrySettings, 'barcodeShowValue' | 'consignmentFontSizePt'>): number {
  if (!settings.barcodeShowValue) return 0;
  const fontPt = Math.max(COURIER_LABEL_SMALL_TEXT_MIN_PT, settings.consignmentFontSizePt - 1);
  return (fontPt * COURIER_LABEL_LINE_HEIGHT * 25.4) / 72;
}

/** Total vertical space consumed by a bottom-positioned, enabled barcode. */
export function courierLabelBottomBarcodeBlockMm(
  settings: Pick<CourierLabelGeometrySettings, 'showBarcode' | 'barcodePosition' | 'barcodeHeightMm' | 'barcodeMarginMm' | 'barcodeShowValue' | 'consignmentFontSizePt'>,
): number {
  if (!settings.showBarcode || settings.barcodePosition !== 'bottom') return 0;
  return settings.barcodeMarginMm + settings.barcodeHeightMm + courierLabelBarcodeValueLineMm(settings);
}

/**
 * Height of the ITEMS heading block: the configured gap after the header,
 * the heading line at its configured line height, and the configured gap
 * before the first row. The item table follows the header immediately —
 * this block is the only space between them.
 */
export function courierLabelItemsHeadingBlockMm(
  settings: Pick<CourierLabelGeometrySettings, 'showItems' | 'itemsHeadingFontSizePt' | 'itemsTopGapMm' | 'itemsHeadingGapMm' | 'itemsHeadingLineHeight'>,
): number {
  if (!settings.showItems) return 0;
  const headingLineMm = (settings.itemsHeadingFontSizePt * settings.itemsHeadingLineHeight * 25.4) / 72;
  return settings.itemsTopGapMm + headingLineMm + settings.itemsHeadingGapMm;
}

/**
 * The one physical geometry of a label, used verbatim by the renderer and by
 * every fitting/pagination calculation. Border width is included: the label
 * article is `box-sizing: border-box`, so the border consumes content space.
 */
export function courierLabelGeometry(settings: CourierLabelGeometrySettings): CourierLabelGeometry {
  const inset = settings.safeMarginMm * 2 + settings.borderWidthMm * 2;
  const contentWidthMm = Math.max(1, settings.labelWidthMm - inset);
  const contentHeightMm = Math.max(1, settings.labelHeightMm - inset);
  const twoColumnHeader = settings.showBarcode && settings.barcodePosition === 'right';
  const halfWidth = (contentWidthMm - COURIER_LABEL_HEADER_COLUMN_GAP_MM) / 2;
  return {
    contentWidthMm,
    contentHeightMm,
    headerHeightMm: 0,
    twoColumnHeader,
    recipientColumnWidthMm: twoColumnHeader ? Math.max(1, halfWidth) : contentWidthMm,
    courierColumnWidthMm: twoColumnHeader ? Math.max(1, halfWidth) : 0,
    bottomBarcodeBlockMm: courierLabelBottomBarcodeBlockMm(settings),
    itemsHeadingBlockMm: courierLabelItemsHeadingBlockMm(settings),
    barcodeAreaWidthMm: Math.max(
      1,
      (twoColumnHeader ? halfWidth : contentWidthMm) - settings.barcodeQuietZoneMm * 2,
    ),
    printedOnFooterMm: courierLabelPrintedFooterMm(settings),
    logoBlockMm: courierLabelLogoBlockMm(settings),
  };
}

/**
 * Height actually available to the item table's rows, given the header height
 * in effect. Every reserved block — safe margins, border, header, bottom
 * barcode (bars + margin + value line), items heading and its gaps, and the
 * printed-on footer at the physical bottom — is subtracted, so a row count
 * derived from this can never be clipped by the renderer. Returns 0 when the
 * item list is hidden.
 */
export function courierLabelItemsAreaHeightMm(
  settings: CourierLabelGeometrySettings,
  effectiveHeaderHeightMm: number,
): number {
  if (!settings.showItems) return 0;
  const geometry = courierLabelGeometry(settings);
  return Math.max(
    0,
    geometry.contentHeightMm - effectiveHeaderHeightMm - geometry.bottomBarcodeBlockMm - geometry.itemsHeadingBlockMm - geometry.printedOnFooterMm,
  );
}

/** Line height of one item-table row at a given font size (mm). */
export function courierLabelItemLineHeightMm(fontSizePt: number, lineHeight: number): number {
  return (fontSizePt * 25.4) / 72 * lineHeight;
}

/**
 * How many table rows fit a vertical space at a given font size.
 * `extraPerRowMm` carries the horizontal table-border thickness when borders
 * are enabled, so bordered rows measure exactly what the renderer draws.
 */
export function courierLabelMaxRows(areaHeightMm: number, fontSizePt: number, lineHeight: number, extraPerRowMm = 0): number {
  const lineMm = courierLabelItemLineHeightMm(fontSizePt, lineHeight);
  if (lineMm <= 0) return 0;
  const stepMm = lineMm + COURIER_LABEL_ROW_GAP_MM + extraPerRowMm;
  // rows × line + (rows − 1) × (gap + border) ≤ area  →  rows ≤ (area + gap + border) / step
  return Math.max(0, Math.floor((areaHeightMm + COURIER_LABEL_ROW_GAP_MM + extraPerRowMm) / stepMm));
}

/* -------------------------------------------------------------------------- */
/* Text measuring                                                              */
/* -------------------------------------------------------------------------- */

/** Counts the natural wrapped lines of a text run in a fixed-width column. */
export function wrappedCourierTextLines(
  text: string,
  maxWidth: number,
  measureText: (value: string) => number,
): number {
  if (!text) return 0;
  const tokens = text.match(/\s+|[^\s]+/g) ?? [];
  let lines = 1;
  let line = '';

  for (const token of tokens) {
    if (/^\s+$/.test(token)) {
      if (!line) continue;
      const candidate = `${line} `;
      if (measureText(candidate) <= maxWidth) line = candidate;
      else {
        lines += 1;
        line = '';
      }
      continue;
    }

    if (measureText(token) <= maxWidth) {
      if (!line || measureText(`${line}${token}`) <= maxWidth) line += token;
      else {
        lines += 1;
        line = token;
      }
      continue;
    }

    // SKUs, phone numbers and consignment IDs can outgrow a narrow column.
    // Match overflow-wrap:anywhere by breaking only that token.
    if (line) {
      lines += 1;
      line = '';
    }
    for (const character of token) {
      if (line && measureText(`${line}${character}`) > maxWidth) {
        lines += 1;
        line = character;
      } else {
        line += character;
      }
    }
  }

  return lines;
}

/**
 * Text estimate of one item row, used only to measure whether a numeric cell
 * outgrew its column. SKU height is measured separately because it may wrap.
 */
export function courierLabelRowText(item: CourierLabelItem): string {
  const cells = courierLabelItemCells(item);
  return `${cells.sku} ${cells.price} ${cells.quantity} ${cells.total}`;
}

/* -------------------------------------------------------------------------- */
/* Recipient / header measuring                                                */
/* -------------------------------------------------------------------------- */

/** The order fields the recipient block prints. */
export type CourierLabelRecipientOrder = {
  code: string;
  brandName: string | null;
  storeName: string;
  customerName: string;
  customerPhone: string | null;
  customerAddress: string;
  courierName: string;
  consignmentId: string;
  codAmount: string;
  bookedAt: string | null;
};

/** `19 Dec 2026` — the label's business-timezone date format, shared by measuring and rendering. */
export function formatCourierLabelDate(value: string | Date): string {
  return formatDate(value instanceof Date ? value.toISOString() : value);
}

/**
 * The booked-at line as plain text — used for fit estimation and tests. The
 * printed-on date is NOT part of this line anymore: it lives in the
 * bottom-right footer with its own reserved geometry.
 */
export function courierLabelDatesText(order: Pick<CourierLabelRecipientOrder, 'bookedAt'>, bookedLabel = 'Booked'): string {
  return order.bookedAt ? `${bookedLabel} ${formatCourierLabelDate(order.bookedAt)}` : '';
}

type MeasureText = (value: string, fontSizePt: number) => number;

/** Height in mm of a wrapped text run at a font size. */
function textBlockMm(text: string, fontSizePt: number, widthMm: number, lineHeight: number, measure: MeasureText): number {
  if (!text) return 0;
  const widthPx = (widthMm / 25.4) * 96;
  const lines = wrappedCourierTextLines(text, widthPx, (value) => measure(value, fontSizePt));
  return lines * courierLabelItemLineHeightMm(fontSizePt, lineHeight);
}

export type CourierLabelHeaderFit = {
  /** Height the recipient column needs (mm). */
  recipientMm: number;
  /**
   * Height of the courier/consignment/COD content (mm) — the right column
   * when two-column, otherwise the block stacked beneath the recipient.
   */
  courierMm: number;
  /** Total header height the content actually needs (mm). */
  neededMm: number;
  /**
   * Legacy field kept for call-site compatibility: the geometry-imposed
   * minimum header height (mm). Always 0 — there is no percentage-based
   * reservation anymore; the header takes the height its content needs.
   */
  configuredMm: number;
  /** Largest header the label can give while keeping the items area usable. */
  maxMm: number;
  /** The height the header will actually be rendered at (mm). */
  effectiveMm: number;
  /** True when the content needs more than `maxMm` — it would be clipped. */
  overflows: boolean;
};

/**
 * Measures the recipient and courier blocks against the REAL visible layout:
 * hidden fields reserve nothing, the two-column split exists only when the
 * barcode is enabled AND positioned right, and the stacked layout is measured
 * as one full-width column. The effective header height is exactly what the
 * content needs (plus its bottom-rule padding) — no percentage of the label
 * is reserved — capped only by the largest height that still leaves a usable
 * items area; `overflows` reports honestly when even that is not enough, so
 * long addresses grow the header instead of being clipped.
 */
export function measureCourierLabelHeader(
  order: CourierLabelRecipientOrder,
  settings: CourierLabelSettings,
  measure: MeasureText,
  // Kept for signature compatibility: the printed-on footer's height is
  // font-derived (a single fixed-format line), so the date value is not
  // needed for measurement anymore.
  printedAt: Date,
): CourierLabelHeaderFit {
  void printedAt;
  const measureText: MeasureText = measure;
  const geometry = courierLabelGeometry(settings);
  const gap = settings.sectionSpacingMm;
  const lineHeight = settings.lineHeight;

  // Recipient column: exactly the fields that are visible, with the renderer's
  // own font sizes, configured line heights, gaps and the customer top spacing.
  const recipientParts: number[] = [];
  if (geometry.logoBlockMm > 0) {
    recipientParts.push(geometry.logoBlockMm);
  }
  if (settings.showBrand) {
    recipientParts.push(textBlockMm(settings.brandName || order.brandName || order.storeName, settings.brandFontSizePt, geometry.recipientColumnWidthMm, settings.brandLineHeight, measureText));
  }
  if (settings.showOrderCode) {
    recipientParts.push(textBlockMm(order.code, settings.orderFontSizePt, geometry.recipientColumnWidthMm, settings.orderLineHeight, measureText));
  }
  // Booked-at line under the order code. The printed-on date lives in the
  // bottom-right footer (its own reserved block), never in this column.
  if (settings.showBookedAt && order.bookedAt) {
    recipientParts.push(textBlockMm(courierLabelDatesText(order, settings.bookedLabel), settings.bookedFontSizePt, geometry.recipientColumnWidthMm, settings.datesLineHeight, measureText));
  }
  if (settings.showCustomerName) {
    recipientParts.push(settings.customerTopGapMm + textBlockMm(order.customerName, settings.customerFontSizePt, geometry.recipientColumnWidthMm, lineHeight, measureText));
  }
  if (settings.showPhone) {
    recipientParts.push(textBlockMm(order.customerPhone || 'Phone not provided', settings.phoneFontSizePt, geometry.recipientColumnWidthMm, lineHeight, measureText));
  }
  if (settings.showAddress) {
    recipientParts.push(textBlockMm(order.customerAddress || 'Delivery address not provided', settings.addressFontSizePt, geometry.recipientColumnWidthMm, settings.addressLineHeight, measureText));
  }
  const recipientMm = recipientParts.reduce((total, part) => total + part, 0) + Math.max(0, recipientParts.length - 1) * gap;

  // Courier column (or stacked block): courier name + page indicator row,
  // consignment ID, optional right barcode, COD line.
  const courierWidthMm = geometry.twoColumnHeader ? geometry.courierColumnWidthMm : geometry.recipientColumnWidthMm;
  const courierParts: number[] = [];
  if (settings.showCourierName || settings.showPageIndicator) {
    const nameMm = settings.showCourierName ? textBlockMm(order.courierName, settings.fontSizePt, courierWidthMm * (settings.showPageIndicator ? 0.7 : 1), lineHeight, measure) : 0;
    const indicatorPt = Math.max(COURIER_LABEL_SMALL_TEXT_MIN_PT, settings.fontSizePt - 1);
    const indicatorMm = settings.showPageIndicator ? courierLabelItemLineHeightMm(indicatorPt, 1.15) : 0;
    courierParts.push(Math.max(nameMm, indicatorMm));
  }
  if (settings.showConsignment) {
    courierParts.push(textBlockMm(order.consignmentId, settings.consignmentFontSizePt, courierWidthMm, settings.consignmentLineHeight, measure));
  }
  if (geometry.twoColumnHeader) {
    // The barcode occupies its configured bar height inside this column.
    courierParts.push(settings.barcodeHeightMm);
  }
  if (settings.showCod) {
    const codValue = Number(order.codAmount) > 0 ? formatWholeTaka(order.codAmount) : settings.prepaidLabel;
    const codWidthMm = courierWidthMm * 0.7;
    const codMm = Math.max(
      courierLabelItemLineHeightMm(settings.fontSizePt, lineHeight),
      textBlockMm(codValue, settings.codFontSizePt, codWidthMm, lineHeight, measure),
    );
    courierParts.push(codMm);
  }
  const courierMm = courierParts.reduce((total, part) => total + part, 0) + Math.max(0, courierParts.length - 1) * gap;

  // Two columns sit side by side; otherwise the courier block stacks below.
  const neededMm = geometry.twoColumnHeader
    ? Math.max(recipientMm, courierMm) + 1 // 1 mm bottom rule padding, matching the renderer
    : recipientMm + gap + courierMm + 1;

  // The header may grow beyond its configured share, but never so far that
  // the items area cannot hold the table header plus one readable item row —
  // and never into the printed-on footer's reserved block at the bottom.
  const itemsReserveMm = settings.showItems
    ? geometry.itemsHeadingBlockMm +
      2 * (courierLabelItemLineHeightMm(COURIER_LABEL_MIN_FONT_PT, lineHeight) + COURIER_LABEL_ROW_GAP_MM + courierLabelTableBorderExtraMm(settings))
    : 0;
  const configuredMm = geometry.headerHeightMm;
  const maxMm = Math.max(configuredMm, geometry.contentHeightMm - geometry.bottomBarcodeBlockMm - geometry.printedOnFooterMm - itemsReserveMm);
  // Content-sized: the header gets the height it needs, no more — the item
  // table then starts immediately below (itemsTopGapMm is the only space
  // between the header rule and the ITEMS heading).
  const effectiveMm = Math.min(neededMm, maxMm);

  return {
    recipientMm,
    courierMm,
    neededMm,
    configuredMm,
    maxMm,
    effectiveMm,
    overflows: neededMm > effectiveMm + 0.01,
  };
}

/* -------------------------------------------------------------------------- */
/* Item table fitting and pagination                                           */
/* -------------------------------------------------------------------------- */

/**
 * Lines the table header row occupies at a given font size. Headings render
 * at the items font size in the configured heading weight and MAY wrap
 * inside their column's text width (e.g. "TOTAL PRICE" on a narrow total
 * column) — the renderer allows that wrap, so pagination must count it.
 * The text measure carries no weight, so heading widths get a conservative
 * bold allowance rather than trusting the regular-weight measurement.
 */
export function courierLabelHeadingLines(
  settings: Pick<
    CourierLabelSettings,
    'skuHeading' | 'priceHeading' | 'qtyHeading' | 'totalHeading' | 'skuColumnWeight' | 'priceColumnWeight' | 'quantityColumnWeight' | 'totalColumnWeight'
  >,
  widthPx: number,
  measureText: (value: string) => number,
): number {
  const widths = courierLabelColumnTextWidths(widthPx, courierLabelSettingsColumnWeights(settings));
  const boldMeasure = (value: string) => measureText(value) * 1.15;
  const headings = [settings.skuHeading, settings.priceHeading, settings.qtyHeading, settings.totalHeading];
  const columnWidths = [widths.sku, widths.price, widths.quantity, widths.total];
  return Math.max(1, ...headings.map((heading, index) => wrappedCourierTextLines(heading, columnWidths[index]!, boldMeasure)));
}

/**
 * Rows the item table needs at this font size: the header (`headerLines`
 * lines) plus, per item, however many lines its SKU wraps to (numeric
 * columns never wrap — their amounts are bounded digits).
 */
function tableRows(
  items: CourierLabelItem[],
  widthPx: number,
  measureText: (value: string) => number,
  weights: CourierLabelColumnWeights = COURIER_LABEL_COLUMN_WEIGHTS,
  headerLines = 1,
): number {
  // Measure wrapping against the TEXT width the renderer leaves inside the
  // cell insets — the same number `CourierLabelItemsTable` renders into.
  const widths = courierLabelColumnTextWidths(widthPx, weights);
  let rows = headerLines; // SKU | PRICE | QTY | TOTAL PRICE header (may wrap)
  for (const item of items) {
    rows += Math.max(1, wrappedCourierTextLines(item.sku, widths.sku, measureText));
  }
  return rows;
}

function fits(
  items: CourierLabelItem[],
  widthPx: number,
  maxRows: number,
  measureText: (value: string) => number,
  weights: CourierLabelColumnWeights = COURIER_LABEL_COLUMN_WEIGHTS,
  headerLines = 1,
): boolean {
  return tableRows(items, widthPx, measureText, weights, headerLines) <= maxRows;
}

/**
 * Chooses the item font and paginates — from the SAME geometry the renderer
 * uses (`courierLabelItemsAreaHeightMm`, including the bottom barcode block,
 * the items heading and every margin).
 *
 * Rules, in order:
 * 1. The CONFIGURED `itemsFontSizePt` is the preferred size. If the whole
 *    table (header row included) fits one label at that size, it is used
 *    unchanged.
 * 2. Otherwise the size steps down in half-point increments toward the
 *    readable minimum (5 pt) and the largest size that fits one page wins.
 * 3. If the table cannot fit one page even at the readable minimum, rows
 *    continue across complete label pages at the readable minimum. No item is
 *    ever removed or truncated; a row taller than the items area is placed
 *    alone and reported through `itemOverflow`.
 *
 * When the item list is hidden (`showItems: false`) nothing is paginated.
 */
export function layoutCourierLabelItems(
  items: CourierLabelItem[],
  settings: CourierLabelGeometrySettings & { itemsFontSizePt: number },
  measureText: (value: string, fontSizePt: number) => number,
  effectiveHeaderHeightMm?: number,
): CourierLabelLayout {
  if (!settings.showItems) {
    return { pages: [[]], fontSizePt: clampItemFont(settings.itemsFontSizePt), maxLines: 0, itemOverflow: false };
  }
  const geometry = courierLabelGeometry(settings);
  // Production callers always pass the header height measured from the real
  // content (`measureCourierLabelHeader` via `prepareCourierLabel`). The
  // geometry fallback is the 0 minimum — never a percentage reservation.
  const headerMm = effectiveHeaderHeightMm ?? geometry.headerHeightMm;
  const areaHeightMm = courierLabelItemsAreaHeightMm(settings, headerMm);
  const widthPx = (geometry.contentWidthMm / 25.4) * 96;
  const weights = courierLabelSettingsColumnWeights(settings);
  const borderExtraMm = courierLabelTableBorderExtraMm(settings);
  const measureAt = (fontSizePt: number) => (value: string) => measureText(value, fontSizePt);

  // Candidate sizes: the configured size first, stepping down to the
  // readable minimum. Ranges agree with the settings schema (5–12 pt).
  const preferred = clampItemFont(settings.itemsFontSizePt);
  const sizes: number[] = [];
  for (let size = preferred; size >= COURIER_LABEL_MIN_FONT_PT; size -= COURIER_LABEL_FONT_STEP_PT) {
    sizes.push(Number(size.toFixed(2)));
  }
  if (sizes[sizes.length - 1] !== COURIER_LABEL_MIN_FONT_PT) sizes.push(COURIER_LABEL_MIN_FONT_PT);

  for (const fontSizePt of sizes) {
    const maxRows = courierLabelMaxRows(areaHeightMm, fontSizePt, settings.lineHeight, borderExtraMm);
    const headerLines = courierLabelHeadingLines(settings, widthPx, measureAt(fontSizePt));
    if (fits(items, widthPx, maxRows, measureAt(fontSizePt), weights, headerLines)) {
      return { pages: [items], fontSizePt, maxLines: maxRows, itemOverflow: false };
    }
  }

  // Continuation pages at the readable minimum — compact, never clipped.
  const fontSizePt = COURIER_LABEL_MIN_FONT_PT;
  const maxRows = Math.max(1, courierLabelMaxRows(areaHeightMm, fontSizePt, settings.lineHeight, borderExtraMm));
  const measure = measureAt(fontSizePt);
  const headerLines = courierLabelHeadingLines(settings, widthPx, measure);
  const pages: CourierLabelItem[][] = [];
  let current: CourierLabelItem[] = [];
  let itemOverflow = false;

  for (const item of items) {
    // An item that cannot fit even on an empty page is placed alone and the
    // overflow is reported — never silently dropped.
    if (!fits([item], widthPx, Math.max(1, maxRows - 1), measure, weights, headerLines)) itemOverflow = true;
    const candidate = [...current, item];
    if (current.length > 0 && !fits(candidate, widthPx, maxRows, measure, weights, headerLines)) {
      pages.push(current);
      current = [item];
    } else {
      current = candidate;
    }
  }
  if (current.length > 0 || pages.length === 0) pages.push(current);

  return { pages, fontSizePt, maxLines: maxRows, itemOverflow };
}

/** Clamps a configured item font into the schema's allowed 5–12 pt range. */
export function clampItemFont(fontSizePt: number): number {
  if (!Number.isFinite(fontSizePt)) return 7;
  return Math.min(COURIER_LABEL_MAX_FONT_PT, Math.max(COURIER_LABEL_MIN_FONT_PT, fontSizePt));
}
