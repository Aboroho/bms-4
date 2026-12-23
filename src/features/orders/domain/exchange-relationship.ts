import { dec, type DecimalValue } from '@/lib/money';

/**
 * Pure helpers for the Exchange relationship section of the order detail page.
 *
 * Everything here works on historical order-line snapshots only — never on the
 * current catalogue price — and never allocates order-level discounts onto an
 * exchange item: a line's own `lineTotal` already carries its line discounts
 * and nothing else.
 */

/** The historical line fields the relationship section reads. */
export type HistoricalExchangeLine = {
  id: string;
  sku: string;
  productTitle: string;
  variantLabel: string | null;
  imageUrl: string | null;
  quantity: number;
  status: string;
  unitPrice: DecimalValue;
  lineTotal: DecimalValue;
};

/**
 * One item row inside the Exchange relationship section — either side, either
 * direction. Always built from historical order-line snapshots, never from the
 * current catalogue price. When the exchange link selected only part of an
 * original line, the displayed total is the line's historical effective unit
 * selling price multiplied by that selected quantity (decimal-safe), not the
 * whole-line total.
 */
export type ExchangeRelationshipItem = {
  id: string;
  imageUrl: string | null;
  productTitle: string;
  variantLabel: string | null;
  sku: string;
  /** Historical effective unit selling price, including line discounts. */
  unitPrice: string;
  /** The displayed quantity: the full line, or the link's selected quantity. */
  quantity: number;
  /** Historical price × displayed quantity (decimal-safe). */
  lineTotal: string;
  /** The item's own OrderLine.status — never the order's or the link's. */
  status: string;
  /** The exchange link lifecycle, when this row represents a link — shown separately. */
  linkStatus: string | null;
};

/**
 * The historical effective unit selling price: the line's own total divided
 * by its quantity, so line discounts are included and order-level discounts
 * are never allocated onto this item. Falls back to the snapshot unit price
 * only for a zero-quantity line (which cannot be displayed as a total anyway).
 */
export function effectiveUnitSellingPrice(line: { quantity: number; unitPrice: DecimalValue; lineTotal: DecimalValue }) {
  return line.quantity > 0 ? dec(line.lineTotal).div(line.quantity) : dec(line.unitPrice);
}

/**
 * One displayed relationship row. `displayedQuantity` is the full line's
 * quantity or the exchange link's selected quantity. A whole-line row keeps
 * the line's own authoritative historical total; a partial row multiplies the
 * effective unit selling price by the selected quantity with decimal
 * arithmetic, so the whole-line total is never shown for a partial selection.
 */
export function relationshipItemFromHistoricalLine(
  line: HistoricalExchangeLine,
  displayedQuantity: number,
  linkStatus: string | null,
  key: string,
): ExchangeRelationshipItem {
  const unitPrice = effectiveUnitSellingPrice(line);
  const isWholeLine = displayedQuantity === line.quantity;
  const lineTotal = isWholeLine ? dec(line.lineTotal) : unitPrice.mul(displayedQuantity);
  return {
    id: key,
    imageUrl: line.imageUrl ?? null,
    productTitle: line.productTitle,
    variantLabel: line.variantLabel ?? null,
    sku: line.sku,
    unitPrice: unitPrice.toFixed(2),
    quantity: displayedQuantity,
    lineTotal: lineTotal.toFixed(2),
    status: line.status,
    linkStatus,
  };
}
