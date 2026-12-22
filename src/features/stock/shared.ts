
import { can } from '@/lib/auth/authorize';/**
 * Client-safe shapes for the Stock page (`/stock`).
 *
 * Kept out of the query module so UI components can import the types without
 * pulling a `server-only` module into the browser bundle.
 */

/** One bucket, in both scopes. `order` is the sum across order-creation stores. */
export type ScopedQuantity = { order: number; visible: number };

export type StockBucketFigures = {
  available: ScopedQuantity;
  booked: ScopedQuantity;
  inAir: ScopedQuantity;
  incomingTransit: ScopedQuantity;
};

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
  available: number;
  booked: number;
  /** This store's own in-air figure. The business-wide total is reported separately. */
  inAir: number;
  incomingTransit: number;
};

export type StockStoreBreakdown = {
  /** The first stock item the breakdown was requested for (the variant id). */
  stockItemId: string;
  sku: string;
  rows: StockStoreBreakdownRow[];
  /** Business-wide In Air for this item — not the sum of the rows above. */
  inAirBusinessWide: number;
};

/** The four buckets shown on the Stock page, in display order. */
export const STOCK_BUCKETS = [
  { key: 'available', label: 'Available' },
  { key: 'booked', label: 'Booked' },
  { key: 'inAir', label: 'In Air' },
  { key: 'incomingTransit', label: 'Incoming transit' },
] as const satisfies ReadonlyArray<{ key: keyof StockBucketFigures; label: string }>;
