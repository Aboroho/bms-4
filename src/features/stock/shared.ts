
/**
 * Client-safe shapes for the Stock page (`/stock`) and the Inventory
 * Products/Variants list (`/inventory`).
 *
 * Kept out of the query module so UI components can import the types without
 * pulling a `server-only` module into the browser bundle.
 */

/** One figure, in both scopes. `order` is the sum across order-creation stores. */
export type ScopedQuantity = { order: number; visible: number };

/**
 * The nine real inventory buckets reported for every figure row, each in both
 * scopes. On hand is deliberately NOT one of them: it is derived from
 * Available + Booked per scope (`onHandFigure`) and is never a database bucket.
 * NULL is never a figure either — it is never displayed or counted.
 */
export type StockBucketFigures = {
  available: ScopedQuantity;
  booked: ScopedQuantity;
  incomingTransit: ScopedQuantity;
  outgoingTransit: ScopedQuantity;
  damaged: ScopedQuantity;
  complete: ScopedQuantity;
  lost: ScopedQuantity;
  inAir: ScopedQuantity;
  lostInAir: ScopedQuantity;
};

/** The figures a row can display: the nine real buckets plus derived On hand. */
export type StockFigureKey = 'onHand' | keyof StockBucketFigures;

/**
 * On hand = Available + Booked, derived independently in each scope:
 * `order` adds the two order-scope figures and `visible` adds the two
 * visible-scope figures. Nothing is read from a bucket or stored.
 */
export function onHandFigure(figures: Pick<StockBucketFigures, 'available' | 'booked'>): ScopedQuantity {
  return {
    order: figures.available.order + figures.booked.order,
    visible: figures.available.visible + figures.booked.visible,
  };
}

/** The displayed value of one figure — derived On hand or a real bucket — in both scopes. */
export function stockFigureOf(figures: StockBucketFigures, key: StockFigureKey): ScopedQuantity {
  return key === 'onHand' ? onHandFigure(figures) : figures[key];
}

export type StockVariantRow = {
  stockItemId: string;
  sku: string;
  label: string | null;
  imageUrl: string | null;
  /** Attribute value ids in the product's attribute order; empty for REGULAR products. */
  attributeValueIds: string[];
  /** Effective customer-facing unit price. */
  price: string;
  figures: StockBucketFigures;
};

export type StockAxisValue = { id: string; value: string };
export type StockAxis = { attributeId: string; name: string; values: StockAxisValue[] };

export type StockProductRow = {
  productId: string;
  title: string;
  baseSku: string;
  imageUrl: string | null;
  categoryName: string;
  /** Effective single price, or the price range when variants differ. */
  price: string;
  priceRange: { min: string; max: string } | null;
  figures: StockBucketFigures;
  /** Attribute dimensions actually used by this product's variants, in catalogue order. */
  axes: StockAxis[];
  variants: StockVariantRow[];
};

export type StockStoreBreakdownRow = {
  storeId: string;
  storeName: string;
  /** Which assignment(s) put this store in the user's visible scope. */
  scope: 'ORDER' | 'STOCK_VIEW' | 'BOTH';
  /** Derived for display: this store's Available + Booked. */
  onHand: number;
  available: number;
  booked: number;
  incomingTransit: number;
  outgoingTransit: number;
  damaged: number;
  complete: number;
  lost: number;
  /** This store's own in-air figure — In air is store-owned like every other bucket. */
  inAir: number;
  /** This store's own lost-in-air figure. */
  lostInAir: number;
};

export type StockStoreBreakdown = {
  /** The first stock item the breakdown was requested for (the variant id). */
  stockItemId: string;
  sku: string;
  rows: StockStoreBreakdownRow[];
};

/**
 * The full figure list in display order. On hand is derived (Available +
 * Booked); NULL is never listed. The Stock page itself shows only
 * `STOCK_PAGE_BUCKETS`; the inventory surfaces show every bucket here.
 */
export const STOCK_BUCKETS = [
  { key: 'onHand', label: 'On hand' },
  { key: 'available', label: 'Available' },
  { key: 'booked', label: 'Booked' },
  { key: 'incomingTransit', label: 'Incoming transit' },
  { key: 'outgoingTransit', label: 'Outgoing transit' },
  { key: 'damaged', label: 'Damaged' },
  { key: 'complete', label: 'Complete' },
  { key: 'lost', label: 'Lost' },
  { key: 'inAir', label: 'In air' },
  { key: 'lostInAir', label: 'Lost in air' },
] as const satisfies ReadonlyArray<{ key: StockFigureKey; label: string }>;

/**
 * The exactly four buckets the Stock page — its product list, variant list and
 * store breakdown — displays, in display order. Incoming transit is strictly
 * the INCOMING_TRANSIT quantity; it is never combined with Outgoing transit,
 * and Outgoing transit, Lost in air and the other inventory buckets are not
 * shown on the Stock page at all.
 */
export const STOCK_PAGE_BUCKETS = [
  { key: 'available', label: 'Available' },
  { key: 'booked', label: 'Booked' },
  { key: 'inAir', label: 'In air' },
  { key: 'incomingTransit', label: 'Incoming transit' },
] as const satisfies ReadonlyArray<{ key: StockFigureKey; label: string }>;

/** The same four buckets on a store-breakdown row, where figures are plain numbers. */
export const STOCK_PAGE_BREAKDOWN_FIGURES: ReadonlyArray<{
  key: string;
  label: string;
  value: (row: StockStoreBreakdownRow) => number;
}> = [
  { key: 'available', label: 'Available', value: (row) => row.available },
  { key: 'booked', label: 'Booked', value: (row) => row.booked },
  { key: 'inAir', label: 'In air', value: (row) => row.inAir },
  { key: 'incomingTransit', label: 'Incoming transit', value: (row) => row.incomingTransit },
];

/* -------------------------------------------------------------------------- */
/* Product-scoped stock (Product Detail -> Inventory tab)                     */
/* -------------------------------------------------------------------------- */

/** One stock item of a product, with its figures already folded into both scopes. */
export type ProductStockItemRow = StockVariantRow & {
  /** The stock item's own active flag. Inactive items keep their full history. */
  isActive: boolean;
  /** Null for a REGULAR product's default stock item. */
  variantId: string | null;
};

/** Store names behind each scope, for the `order (visible)` explanation. */
export type StockScopeLabels = {
  order: string[];
  stockView: string[];
};

/**
 * One product's stock, read by the Stock feature for the Product Detail
 * Inventory tab. Declared here, in the client-safe module, so UI components can
 * type their props without importing a `server-only` query module.
 */
export type ProductStockVisibility = {
  productId: string;
  title: string;
  baseSku: string;
  status: 'ACTIVE' | 'INACTIVE' | 'ARCHIVED';
  productIsArchived: boolean;
  /** Attribute dimensions actually used by this product's variants, in catalogue order. */
  axes: StockAxis[];
  /** Every stock item of the product, active and inactive, with its scoped figures. */
  items: ProductStockItemRow[];
  /** Product-wide totals, folded the same way as a Stock page product row. */
  figures: StockBucketFigures;
  scopeLabels: StockScopeLabels;
  /** True when the user may see at least one store's stock at all. */
  hasStockScope: boolean;
};

/* -------------------------------------------------------------------------- */
/* Product-scoped INVENTORY (Product Detail -> Inventory tab)                 */
/* -------------------------------------------------------------------------- */

/**
 * One store's figures for one stock item, as the Product Detail Inventory tab
 * shows them. Plain numbers across every real inventory bucket, exactly as the
 * Inventory page reports them, so the two never disagree.
 */
export type ProductInventoryStoreRow = {
  storeId: string;
  storeName: string;
  available: number;
  booked: number;
  incomingTransit: number;
  outgoingTransit: number;
  damaged: number;
  complete: number;
  lost: number;
  inAir: number;
  lostInAir: number;
};

/** One stock item of a product, with its totals and its per-store breakdown. */
export type ProductInventoryItemRow = StockVariantRow & {
  isActive: boolean;
  variantId: string | null;
  /** Summed across the stores this user may view inventory in. */
  figures: StockBucketFigures;
  /** The same figures split per authorized store, ready to render. */
  byStore: ProductInventoryStoreRow[];
};

/**
 * One product's inventory, read for the Product Detail Inventory tab.
 *
 * Authorised by `inventory.view` in each store — NOT by `inventory.stock.view`
 * and not by the ability to view the product. A store the user may not read
 * inventory in never appears in `storeNames`, in any `byStore` list, or in any
 * total.
 */
export type ProductInventoryView = {
  productId: string;
  title: string;
  baseSku: string;
  status: 'ACTIVE' | 'INACTIVE' | 'ARCHIVED';
  productIsArchived: boolean;
  axes: StockAxis[];
  /** Every stock item of the product, active and inactive, with its figures. */
  items: ProductInventoryItemRow[];
  /** Product-wide totals across the authorized stores. */
  figures: StockBucketFigures;
  /** Names of the stores the figures were summed from, for the explanation line. */
  storeNames: string[];
  /** True when the user may view inventory in at least one store. */
  hasInventoryScope: boolean;
};
