import type { ProductType, RecordStatus } from '@prisma/client';

/**
 * Client-safe contracts for the ecommerce-style Product List.
 *
 * The Product List is a card grid with three status tabs rather than a table,
 * so these are the shapes the cards and the Add to Cart dialog are built from.
 * They live in `domain/` (no `server-only`, no database access) so UI
 * components and the route can import them through the feature's `shared`
 * barrel, while the queries that produce them stay in `application/queries`.
 */

export type ProductStatusTab = 'ACTIVE' | 'INACTIVE' | 'ARCHIVED';

/** The three status tabs, in the order they are shown. Active is the default. */
export const PRODUCT_STATUS_TABS: ReadonlyArray<{ id: ProductStatusTab; label: string }> = [
  { id: 'ACTIVE', label: 'Active' },
  { id: 'INACTIVE', label: 'Inactive' },
  { id: 'ARCHIVED', label: 'Archived' },
];

export type ProductGridCard = {
  id: string;
  title: string;
  baseSku: string;
  productType: ProductType;
  status: RecordStatus;
  primaryImage: string | null;
  categoryName: string;
  brandName: string | null;
  /**
   * The effective selling price for a regular product, and the lowest effective
   * price across sellable variants for a variant one.
   */
  price: string;
  /** Set only when the product's sellable variants differ in effective price. */
  priceRange: { min: string; max: string } | null;
  /** True when a discount makes the effective price lower than the selling price. */
  hasDiscount: boolean;
  /** How many sellable stock items the Add to Cart dialog will offer. */
  sellableCount: number;
  /** True only when this product may be added to the cart right now. */
  sellable: boolean;
};

/** One sellable variant offered by the Add to Cart dialog. */
export type ProductCartOption = {
  stockItemId: string;
  sku: string;
  /** The variant this item belongs to; null for a regular product's default item. */
  variantId: string | null;
  /** Attribute value ids of that variant, used to resolve an attribute selection. */
  attributeValueIds: string[];
  /** Attribute values in catalogue order, e.g. ['Red', 'M']. Empty for a regular product. */
  attributeValues: Array<{ attributeName: string; value: string }>;
  /** Null for a regular product's default stock item. */
  variantLabel: string | null;
  imageUrl: string | null;
  /** Effective selling price the customer pays. */
  price: string;
  /** The price before discount, present only when a discount applies. */
  listPrice: string | null;
  /** Whether this item can actually be ordered today. */
  inStock: boolean;
};

/** One selectable attribute axis offered by the Add to Cart selector. */
export type ProductCartAxisValue = {
  id: string;
  value: string;
  /** The image attached to THIS product's own attribute value, when it has one. */
  imageUrl: string | null;
};

export type ProductCartAxis = {
  attributeId: string;
  name: string;
  values: ProductCartAxisValue[];
};

export type ProductCartOptions = {
  productId: string;
  title: string;
  baseSku: string;
  productType: ProductType;
  /** The product's own base image, shown until a selection refines it. */
  imageUrl: string | null;
  /** True when the product may be added to the cart at all. */
  sellable: boolean;
  /** Why not, when `sellable` is false. */
  reason: string | null;
  /** Attributes the customer picks from. Empty when there is nothing to choose. */
  axes: ProductCartAxis[];
  options: ProductCartOption[];
};

/**
 * One Product List quick-view attempt: the product's real sellable variants
 * (never synthesised combinations) with the Available figure in both Stock
 * scopes when — and only when — the viewer holds `inventory.stock.view` in
 * at least one assigned store. `availableByStockItemId` is null when stock
 * was not queried at all, which the UI must render as "not shown", never as
 * zero.
 */
export type ProductQuickViewVariant = {
  stockItemId: string;
  sku: string;
  variantId: string | null;
  label: string | null;
  attributeValueIds: string[];
  imageUrl: string | null;
  price: string;
  listPrice: string | null;
};

export type ProductQuickView = {
  productId: string;
  title: string;
  baseSku: string;
  productType: ProductType;
  imageUrl: string | null;
  sellable: boolean;
  reason: string | null;
  axes: ProductCartAxis[];
  variants: ProductQuickViewVariant[];
  /** Available as {order scope, visible scope} per stock item; null = not queried (no permission). */
  availableByStockItemId: Record<string, { order: number; visible: number }> | null;
};

export type ProductGridFilters = {
  q?: string;
  status: ProductStatusTab;
  type?: ProductType | 'ALL';
  categoryId?: string;
  brandId?: string;
  page: number;
  pageSize: number;
};

/** The status-tab counts shown above the grid. */
export type ProductStatusCounts = Record<ProductStatusTab, number>;
