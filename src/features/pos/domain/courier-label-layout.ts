
import { can } from '@/lib/auth/authorize';export type CourierLabelItem = { sku: string; quantity: number };

export type CourierLabelLayout = {
  pages: CourierLabelItem[][];
  fontSizePt: number;
  maxLines: number;
};

export const COURIER_LABEL_MIN_FONT_PT = 6;
export const COURIER_LABEL_MAX_FONT_PT = 9;
export const COURIER_LABEL_FONT_STEP_PT = 0.5;
export const COURIER_LABEL_LINE_HEIGHT = 1.15;

export function formatCourierLabelItem(item: CourierLabelItem): string {
  return `${item.sku} × ${item.quantity}`;
}

export function formatCourierLabelItems(items: CourierLabelItem[]): string {
  return items.map(formatCourierLabelItem).join(' · ');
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

/** Counts the natural wrapped lines of the label's inline, space-separated item text. */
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

function fits(items: CourierLabelItem[], widthPx: number, maxLines: number, measureText: (value: string) => number): boolean {
  return wrappedCourierTextLines(formatCourierLabelItems(items), widthPx, measureText) <= maxLines;
}

/**
 * Chooses the largest readable item font that fits all entries on one label.
 * If even the minimum font cannot fit, entries are continued across complete
 * label pages; no item is removed or truncated.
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
