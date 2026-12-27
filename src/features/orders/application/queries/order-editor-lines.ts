/**
 * The Edit-items editor's line collection: which persisted order lines are
 * editable, and how they merge. Extracted from the order-detail page query
 * so the rule is testable without a request session; the page query remains
 * the only caller.
 */
/** One persisted order line as the editor-line builder consumes it. */
export type OrderEditorLineSource = {
  id: string;
  stockItemId: string;
  sku: string;
  productTitle: string;
  variantLabel: string | null;
  imageUrl: string | null;
  quantity: number;
  status: string;
  unitPrice: { toString(): string };
  listPrice: { toString(): string } | null;
  discountType: string | null;
  discountValue: { toString(): string } | null;
  attributesSnapshot?: unknown;
  stockItem?: {
    productId?: string | null;
    variant?: { attributes?: Array<{ attributeId: string; attributeValueId: string }> } | null;
  } | null;
};

/** One row of the Edit-items window's editable line collection. */
export type OrderEditorLine = {
  id: string;
  stockItemId: string;
  sku: string;
  productTitle: string;
  variantLabel: string | null;
  imageUrl: string | null;
  quantity: number;
  unitPrice: string;
  listPrice: string;
  discountType: 'FIXED' | 'PERCENT' | null;
  discountValue: string | null;
  /** Owning catalogue product + the line variant's structured attribute
   *  selection, when the cached aggregate carries them (entries written
   *  before the stock-item identity was selected lack both — the editor
   *  then keeps the historical snapshot only). */
  productId: string | null;
  attributeSelection: Record<string, string> | null;
  /** Historical attribute value labels from the line snapshot, shown as
   *  chips whenever no live product detail could be loaded. */
  attributeValues: string[];
};

/**
 * Build the Edit-items window's editable line collection from the order's
 * persisted lines, merging rows that share a stock item into one editable
 * line (quantities and fixed discounts summed).
 *
 * Cancelled lines are excluded BEFORE merging: a cancelled row is history
 * (it stays visible in the normal line-item display, untouched), never an
 * editable line — and its quantity must never be folded into an active
 * line for the same stock item. If every line is cancelled the collection
 * is empty, and the editor's existing at-least-one-line rule then blocks
 * saving an empty order while still allowing a new product to be added.
 */
export function buildOrderEditorLines(lines: readonly OrderEditorLineSource[]): OrderEditorLine[] {
  const editorLinesByStock = new Map<string, OrderEditorLine>();
  for (const line of lines) {
    if (line.status === 'CANCELLED') continue;
    const existing = editorLinesByStock.get(line.stockItemId);
    const discountType = (line.discountType as 'FIXED' | 'PERCENT' | null) ?? null;
    const lineDiscountValue = line.discountValue?.toString() ?? null;
    if (!existing) {
      const selectionEntries = (line.stockItem?.variant?.attributes ?? []).map(
        (attribute) => [attribute.attributeId, attribute.attributeValueId] as const,
      );
      editorLinesByStock.set(line.stockItemId, {
        id: line.id, stockItemId: line.stockItemId, sku: line.sku, productTitle: line.productTitle,
        variantLabel: line.variantLabel, imageUrl: line.imageUrl ?? null, quantity: line.quantity,
        unitPrice: line.unitPrice.toString(), listPrice: (line.listPrice ?? line.unitPrice).toString(),
        discountType, discountValue: lineDiscountValue,
        productId: line.stockItem?.productId ?? null,
        attributeSelection: selectionEntries.length > 0 ? Object.fromEntries(selectionEntries) : null,
        attributeValues: Array.isArray(line.attributesSnapshot)
          ? line.attributesSnapshot.filter((value): value is string => typeof value === 'string')
          : [],
      });
    } else {
      existing.quantity += line.quantity;
      if (discountType === 'FIXED' && lineDiscountValue) {
        existing.discountValue = (Number(existing.discountValue ?? 0) + Number(lineDiscountValue)).toFixed(2);
      }
    }
  }
  return [...editorLinesByStock.values()];
}

