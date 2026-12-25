/**
 * When a product may be permanently deleted.
 *
 * Pure rules, no database access, so the Product List, the Product Detail page
 * and the server command all agree on what "eligible" means. The server
 * re-derives every one of these counts immediately before deleting — this
 * module only decides how they are presented.
 *
 * The distinction that matters here is between two kinds of relation:
 *
 *   • **Protected business or external history.** Orders, exchanges, purchases,
 *     receipts, transfers, inventory movements, adjustments, balances, rack
 *     records, ecommerce site publication, customer reviews and wishlists. A
 *     product referenced by any of these can never be deleted — deleting it
 *     would destroy history that belongs to the business or to a customer.
 *
 *   • **Product-owned catalogue data.** Images, specifications, tags, product
 *     attributes (and their selected values), category-attribute values,
 *     variants and variant attribute assignments. These describe the product
 *     and nothing else, so they are removed with it.
 *
 * Archive remains the reversible alternative for every blocked case.
 */

/** One category of protected history, with the count that blocks deletion. */
export type ProductDeletionBlocker = {
  /** Stable machine code, e.g. `ORDER_HISTORY`. */
  code: ProductDeletionBlockerCode;
  /** Plain-language explanation for the person looking at the product. */
  label: string;
  /** How many referencing records exist. Always >= 1 for a real blocker. */
  count: number;
};

export type ProductDeletionBlockerCode =
  | 'ORDER_HISTORY'
  | 'PURCHASE_HISTORY'
  | 'RECEIPT_HISTORY'
  | 'TRANSFER_HISTORY'
  | 'INVENTORY_MOVEMENTS'
  | 'INVENTORY_ADJUSTMENTS'
  | 'INVENTORY_BALANCES'
  | 'RACK_RECORDS'
  | 'ECOMMERCE_PUBLICATION'
  | 'ECOMMERCE_REVIEWS'
  | 'ECOMMERCE_WISHLIST';

/**
 * Every protected relation, in the order a person would want to read them.
 *
 * `relation` names the Prisma model the count came from so the server command
 * and this presentation can never drift apart silently.
 */
export const PRODUCT_DELETION_PROTECTIONS: ReadonlyArray<{
  code: ProductDeletionBlockerCode;
  label: (count: number) => string;
}> = [
  { code: 'ORDER_HISTORY', label: (count) => `${count} order line${count === 1 ? '' : 's'} (orders, exchanges and returns keep their history here)` },
  { code: 'PURCHASE_HISTORY', label: (count) => `${count} purchase order line${count === 1 ? '' : 's'}` },
  { code: 'RECEIPT_HISTORY', label: (count) => `${count} goods receipt line${count === 1 ? '' : 's'}` },
  { code: 'TRANSFER_HISTORY', label: (count) => `${count} stock transfer line${count === 1 ? '' : 's'}` },
  { code: 'INVENTORY_MOVEMENTS', label: (count) => `${count} stock movement${count === 1 ? '' : 's'} in the ledger` },
  { code: 'INVENTORY_ADJUSTMENTS', label: (count) => `${count} stock adjustment line${count === 1 ? '' : 's'}` },
  { code: 'INVENTORY_BALANCES', label: (count) => `${count} inventory balance${count === 1 ? '' : 's'}` },
  { code: 'RACK_RECORDS', label: (count) => `${count} rack record${count === 1 ? '' : 's'} (ready parcel rack stock or pending)` },
  { code: 'ECOMMERCE_PUBLICATION', label: (count) => `${count} ecommerce site publication${count === 1 ? '' : 's'}` },
  { code: 'ECOMMERCE_REVIEWS', label: (count) => `${count} customer product review${count === 1 ? '' : 's'}` },
  { code: 'ECOMMERCE_WISHLIST', label: (count) => `${count} customer wishlist entr${count === 1 ? 'y' : 'ies'}` },
];

/** Raw protected-relation counts for one product, as read from the database. */
export type ProductDeletionCounts = Partial<Record<ProductDeletionBlockerCode, number>>;

/**
 * Turns raw counts into the list of blockers a person can act on. Zero and
 * missing counts are not blockers — a product with no history is deletable.
 */
export function deletionBlockers(counts: ProductDeletionCounts): ProductDeletionBlocker[] {
  const blockers: ProductDeletionBlocker[] = [];
  for (const protection of PRODUCT_DELETION_PROTECTIONS) {
    const count = counts[protection.code] ?? 0;
    if (count > 0) blockers.push({ code: protection.code, label: protection.label(count), count });
  }
  return blockers;
}

export type ProductDeletionEligibility = {
  eligible: boolean;
  blockers: ProductDeletionBlocker[];
  /** One sentence a person can act on, ready to render. Never a database error. */
  message: string;
};

/**
 * The eligibility verdict, including the sentence shown in the confirmation
 * dialog and in the refusal message.
 */
export function evaluateProductDeletion(counts: ProductDeletionCounts): ProductDeletionEligibility {
  const blockers = deletionBlockers(counts);
  if (blockers.length === 0) {
    return {
      eligible: true,
      blockers: [],
      message: 'This product has no orders, purchases, transfers, stock history or ecommerce associations, so it can be permanently deleted.',
    };
  }
  const summary = blockers.map((blocker) => blocker.label).join('; ');
  return {
    eligible: false,
    blockers,
    message: `This product cannot be permanently deleted because it is still referenced by ${summary}. Archive it instead — archiving keeps every record intact and can be undone.`,
  };
}
