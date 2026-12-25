/**
 * Staff-facing wording for Ready Parcel rack problems.
 *
 * The validation policy (`policies/ready-parcel.policy.ts`) stays pure and
 * reports *codes* plus the technical identifiers involved. This module turns
 * those codes into the short, actionable sentences staff should see, and
 * resolves stock-item references to a product name and SKU taken from the
 * frozen order snapshot — which already carries both — so a raw database ID
 * never reaches the interface. The technical detail is still logged on the
 * server by the callers.
 */

/** Machine-readable reason a saved rack allocation cannot be applied. */
export type ReadyParcelIssueCode =
  | 'ALLOCATION_DUPLICATE_VARIANT'
  | 'ALLOCATION_VARIANT_SET_MISMATCH'
  | 'ALLOCATION_MISSING_VARIANT'
  | 'ALLOCATION_UNEXPECTED_VARIANT'
  | 'ALLOCATION_PENDING_RACK_IN'
  | 'ALLOCATION_PENDING_RACK_OUT'
  | 'ALLOCATION_PENDING_RACK_BOTH'
  | 'ALLOCATION_NOT_FULLY_COVERED'
  | 'ALLOCATION_DUPLICATE_RACK'
  | 'ALLOCATION_RACK_MISSING'
  | 'ALLOCATION_RACK_RENUMBERED'
  | 'ALLOCATION_RACK_STOCK_CHANGED'
  | 'ALLOCATION_RACK_QUANTITY_INVALID'
  | 'ALLOCATION_INCOMPLETE'
  | 'ALLOCATION_LINE_MISMATCH'
  | 'ALLOCATION_LINE_INCOMPLETE'
  | 'ALLOCATION_LINES_MISSING'
  | 'ALLOCATION_LINE_RACK_MISMATCH'
  | 'ALLOCATION_INSUFFICIENT_UNRESERVED';

/** One reason a frozen allocation cannot be applied. Domain-level, no wording. */
export type ReadyParcelAllocationIssue = {
  code: ReadyParcelIssueCode;
  /** Technical identifier — resolved to a product name and SKU before display. */
  stockItemId?: string;
  lineId?: string;
  rackNumber?: number;
};

/** Product identity shown to staff instead of a stock-item ID. */
export type ReadyParcelItemLabel = {
  productName: string;
  sku: string;
};

export type ReadyParcelLabelLookup = Map<string, ReadyParcelItemLabel>;

/** A conflict as the interface renders it: stable key plus finished sentence. */
export type ReadyParcelConflict = {
  key: string;
  message: string;
};

export const GENERIC_ALLOCATION_MESSAGE = 'The saved rack selection needs to be updated.';
export const RACK_QUANTITY_CHANGED_MESSAGE = 'Rack quantity changed. Review the allocation again.';
export const INSUFFICIENT_RACK_STOCK_MESSAGE = 'Not enough stock is available in the selected racks.';
export const PENDING_RACK_IN_MESSAGE = 'Complete the pending rack-in before packaging this product.';
export const PENDING_RACK_OUT_MESSAGE = 'Complete the pending rack-out before packaging this product.';
export const PENDING_RACK_BOTH_MESSAGE = 'Complete the pending rack work before packaging this product.';

/** `Canvas bag (BAG-001)` — never a database ID. */
export function formatItemLabel(label: ReadyParcelItemLabel | undefined): string | null {
  if (!label) return null;
  const name = label.productName.trim();
  const sku = label.sku.trim();
  if (name && sku) return `${name} (${sku})`;
  return name || sku || null;
}

/**
 * The SKU on its own. Ready Parcel item cards identify stock by SKU only, so
 * staff-facing conflict sentences in the workspace use this form; the product
 * title stays in the server snapshot, it is simply not rendered.
 */
export function formatSkuLabel(label: ReadyParcelItemLabel | undefined): string | null {
  if (!label) return null;
  const sku = label.sku.trim();
  return sku || label.productName.trim() || null;
}

/**
 * Frozen order lines already carry the product title and SKU, so the lookup
 * the interface needs is built from the snapshot with no extra query.
 */
export function stockItemLabelsFromLines(
  lines: Array<{ stockItemId: string; productTitle: string; variantLabel: string | null; sku: string }>,
): ReadyParcelLabelLookup {
  const labels: ReadyParcelLabelLookup = new Map();
  for (const line of lines) {
    if (labels.has(line.stockItemId)) continue;
    labels.set(line.stockItemId, {
      productName: line.variantLabel ? `${line.productTitle} · ${line.variantLabel}` : line.productTitle,
      sku: line.sku,
    });
  }
  return labels;
}

function describe(issue: ReadyParcelAllocationIssue, labels: ReadyParcelLabelLookup): string | null {
  return issue.stockItemId ? formatSkuLabel(labels.get(issue.stockItemId)) : null;
}

/** One short, actionable sentence per issue. No IDs, no validator jargon. */
export function readyParcelIssueMessage(
  issue: ReadyParcelAllocationIssue,
  labels: ReadyParcelLabelLookup,
): string {
  const item = describe(issue, labels);
  const rack = typeof issue.rackNumber === 'number' ? `Rack ${issue.rackNumber}` : null;
  switch (issue.code) {
    case 'ALLOCATION_PENDING_RACK_IN':
      return item ? `${PENDING_RACK_IN_MESSAGE.replace('this product', item)}` : PENDING_RACK_IN_MESSAGE;
    case 'ALLOCATION_PENDING_RACK_OUT':
      return item ? `${PENDING_RACK_OUT_MESSAGE.replace('this product', item)}` : PENDING_RACK_OUT_MESSAGE;
    case 'ALLOCATION_PENDING_RACK_BOTH':
      return item ? `${PENDING_RACK_BOTH_MESSAGE.replace('this product', item)}` : PENDING_RACK_BOTH_MESSAGE;
    case 'ALLOCATION_RACK_STOCK_CHANGED':
      return rack ? `${rack} quantity changed. Review the allocation again.` : RACK_QUANTITY_CHANGED_MESSAGE;
    case 'ALLOCATION_RACK_RENUMBERED':
      return rack ? `${rack} was renumbered. Review the allocation again.` : GENERIC_ALLOCATION_MESSAGE;
    case 'ALLOCATION_RACK_MISSING':
      return rack && item
        ? `${rack} no longer holds ${item}. Review the allocation again.`
        : `${rack ?? 'A selected rack'} no longer holds this product. Review the allocation again.`;
    case 'ALLOCATION_INSUFFICIENT_UNRESERVED':
      return rack ? `Not enough stock is available in ${rack}.` : INSUFFICIENT_RACK_STOCK_MESSAGE;
    case 'ALLOCATION_NOT_FULLY_COVERED':
    case 'ALLOCATION_INCOMPLETE':
      return item ? `Not enough stock is available in the selected racks for ${item}.` : INSUFFICIENT_RACK_STOCK_MESSAGE;
    case 'ALLOCATION_RACK_QUANTITY_INVALID':
    case 'ALLOCATION_DUPLICATE_RACK':
    case 'ALLOCATION_DUPLICATE_VARIANT':
    case 'ALLOCATION_VARIANT_SET_MISMATCH':
    case 'ALLOCATION_MISSING_VARIANT':
    case 'ALLOCATION_UNEXPECTED_VARIANT':
    case 'ALLOCATION_LINE_MISMATCH':
    case 'ALLOCATION_LINE_INCOMPLETE':
    case 'ALLOCATION_LINES_MISSING':
    case 'ALLOCATION_LINE_RACK_MISMATCH':
      return GENERIC_ALLOCATION_MESSAGE;
  }
}

/**
 * Two issues are "the same underlying problem" when they would produce the
 * same sentence, so the interface shows one alert instead of several.
 */
export function readyParcelIssueKey(issue: ReadyParcelAllocationIssue): string {
  return `${issue.code}:${issue.stockItemId ?? ''}:${issue.rackNumber ?? ''}`;
}

/** Turns domain issues into deduplicated, ready-to-render conflicts. */
export function readyParcelConflicts(
  issues: ReadyParcelAllocationIssue[],
  labels: ReadyParcelLabelLookup,
): ReadyParcelConflict[] {
  const seenMessages = new Set<string>();
  const conflicts: ReadyParcelConflict[] = [];
  for (const issue of issues) {
    const message = readyParcelIssueMessage(issue, labels);
    if (seenMessages.has(message)) continue;
    seenMessages.add(message);
    conflicts.push({ key: readyParcelIssueKey(issue), message });
  }
  return conflicts;
}

/** First friendly sentence, for a single-line error or toast. */
export function firstReadyParcelMessage(
  issues: ReadyParcelAllocationIssue[],
  labels: ReadyParcelLabelLookup,
  fallback = GENERIC_ALLOCATION_MESSAGE,
): string {
  for (const issue of issues) {
    const message = readyParcelIssueMessage(issue, labels);
    if (message) return message;
  }
  return fallback;
}
