/**
 * Courier label item table + layout.
 *
 * Every line item prints on its own row with the columns
 * `SKU | PRICE | QTY | TOTAL PRICE`. PRICE is the historical unit selling
 * price stored on the order line and TOTAL PRICE the historical line total —
 * never a current catalogue price. Every displayed monetary amount on the
 * label (unit price, line total, COD) is formatted as a whole integer for
 * print without changing any stored value or business calculation.
 */

import { ROUND_HALF_UP, dec } from '@/lib/money';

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
};

export const COURIER_LABEL_MIN_FONT_PT = 6;
export const COURIER_LABEL_MAX_FONT_PT = 9;
export const COURIER_LABEL_FONT_STEP_PT = 0.5;
export const COURIER_LABEL_LINE_HEIGHT = 1.15;

/** Column headings of the item table, in printing order. */
export const COURIER_LABEL_COLUMNS = ['SKU', 'PRICE', 'QTY', 'TOTAL PRICE'] as const;

/**
 * Share of the item-table width each column receives. SKU takes the flexible
 * remainder; the three numeric columns are right-aligned and never wrap.
 */
export const COURIER_LABEL_COLUMN_WEIGHTS = { price: 0.2, quantity: 0.1, total: 0.26 } as const;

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

/** One item's printed cells, in column order: SKU, PRICE, QTY, TOTAL PRICE. */
export function courierLabelItemCells(item: CourierLabelItem): { sku: string; price: string; quantity: string; total: string } {
  return {
    sku: item.sku,
    price: formatWholeAmount(item.unitPrice),
    quantity: String(item.quantity),
    total: formatWholeAmount(item.lineTotal),
  };
}

/** Geometry the layout shares with the renderer, so the two cannot drift. */
export type CourierLabelLayoutOptions = {
  /** Uniform safe margin inside the physical label (mm). */
  safeMarginMm?: number;
  /** Share of the inner height reserved for the recipient/courier block. */
  headerRatioPercent?: number;
  /** Height of the “ITEMS” heading plus its gaps (mm). */
  itemsHeadingMm?: number;
  /** Multiplier applied to the font size for the line box (mm). */
  lineHeight?: number;
};

export const COURIER_LABEL_DEFAULT_OPTIONS: Required<CourierLabelLayoutOptions> = {
  safeMarginMm: 2,
  headerRatioPercent: 52,
  itemsHeadingMm: 3.7,
  lineHeight: COURIER_LABEL_LINE_HEIGHT,
};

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

    // SKUs have a fixed database limit but can still be longer than a narrow
    // label column. Match overflow-wrap:anywhere by breaking only that token.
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

/** Column widths in px for a given content width — shared with the renderer. */
export function courierLabelColumnWidths(widthPx: number): { sku: number; price: number; quantity: number; total: number } {
  return {
    sku: widthPx * (1 - COURIER_LABEL_COLUMN_WEIGHTS.price - COURIER_LABEL_COLUMN_WEIGHTS.quantity - COURIER_LABEL_COLUMN_WEIGHTS.total),
    price: widthPx * COURIER_LABEL_COLUMN_WEIGHTS.price,
    quantity: widthPx * COURIER_LABEL_COLUMN_WEIGHTS.quantity,
    total: widthPx * COURIER_LABEL_COLUMN_WEIGHTS.total,
  };
}

/**
 * Text estimate of one item row, used only to measure whether a numeric cell
 * outgrew its column. SKU height is measured separately because it may wrap.
 */
export function courierLabelRowText(item: CourierLabelItem): string {
  const cells = courierLabelItemCells(item);
  return `${cells.sku} ${cells.price} ${cells.quantity} ${cells.total}`;
}

function pageCapacity(widthMm: number, heightMm: number, fontSizePt: number, options: Required<CourierLabelLayoutOptions>) {
  const inset = options.safeMarginMm * 2;
  const contentWidthMm = Math.max(1, widthMm - inset);
  const contentHeightMm = Math.max(1, heightMm - inset);
  const headerHeightMm = contentHeightMm * (options.headerRatioPercent / 100);
  const textHeightMm = Math.max(0, contentHeightMm - headerHeightMm - options.itemsHeadingMm);
  const lineHeightMm = (fontSizePt * 25.4 / 72) * options.lineHeight;
  return {
    widthPx: contentWidthMm * 96 / 25.4,
    maxLines: Math.max(1, Math.floor(textHeightMm / lineHeightMm)),
  };
}

/**
 * Rows the item table needs at this font size: one header row plus, per item,
 * however many lines its SKU wraps to (numeric columns never wrap — their
 * amounts are bounded digits).
 */
function tableRows(items: CourierLabelItem[], widthPx: number, measureText: (value: string) => number): number {
  const widths = courierLabelColumnWidths(widthPx);
  let rows = 1; // SKU | PRICE | QTY | TOTAL PRICE header
  for (const item of items) {
    rows += Math.max(1, wrappedCourierTextLines(item.sku, widths.sku, measureText));
  }
  return rows;
}

function fits(items: CourierLabelItem[], widthPx: number, maxLines: number, measureText: (value: string) => number): boolean {
  return tableRows(items, widthPx, measureText) <= maxLines;
}

/**
 * Chooses the largest readable item font that fits the whole item table —
 * header row included — on one label. If even the minimum font cannot fit,
 * rows continue across complete label pages; no item is removed or truncated.
 */
export function layoutCourierLabelItems(
  items: CourierLabelItem[],
  widthMm: number,
  heightMm: number,
  measureText: (value: string, fontSizePt: number) => number,
  options: CourierLabelLayoutOptions = {},
): CourierLabelLayout {
  const resolved = { ...COURIER_LABEL_DEFAULT_OPTIONS, ...options };
  const sizes: number[] = [];
  for (let size = COURIER_LABEL_MAX_FONT_PT; size >= COURIER_LABEL_MIN_FONT_PT; size -= COURIER_LABEL_FONT_STEP_PT) {
    sizes.push(Number(size.toFixed(1)));
  }

  for (const fontSizePt of sizes) {
    const capacity = pageCapacity(widthMm, heightMm, fontSizePt, resolved);
    const measure = (value: string) => measureText(value, fontSizePt);
    if (fits(items, capacity.widthPx, capacity.maxLines, measure)) {
      return { pages: [items], fontSizePt, maxLines: capacity.maxLines };
    }
  }

  const fontSizePt = COURIER_LABEL_MIN_FONT_PT;
  const capacity = pageCapacity(widthMm, heightMm, fontSizePt, resolved);
  const measure = (value: string) => measureText(value, fontSizePt);
  const pages: CourierLabelItem[][] = [];
  let current: CourierLabelItem[] = [];

  for (const item of items) {
    const candidate = [...current, item];
    if (current.length > 0 && !fits(candidate, capacity.widthPx, capacity.maxLines, measure)) {
      pages.push(current);
      current = [item];
    } else {
      current = candidate;
    }
  }
  if (current.length > 0 || pages.length === 0) pages.push(current);

  return { pages, fontSizePt, maxLines: capacity.maxLines };
}
