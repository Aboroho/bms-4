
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
 * The ten figures shown on product and variant rows, in display order. On hand
 * is derived (Available + Booked); NULL is never listed.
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
