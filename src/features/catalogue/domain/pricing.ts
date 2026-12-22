import type { Prisma } from '@prisma/client';
import { dec } from '@/lib/money';
import { can } from '@/lib/auth/authorize';

/**
 * Product and variant pricing policy.
 *
 * ## Where a price comes from
 *
 * A product carries the base price everything starts from:
 *
 *   - `sellingPrice`  — the list/default selling price ("MRP");
 *   - `discountPrice` — an optional promotional price for the whole product.
 *
 * A variant may override either, and may explicitly refuse an inherited
 * discount:
 *
 * | variant.sellingPrice | variant.discountPrice | variant.discountDisabled | effective selling | effective discount |
 * | -------------------- | --------------------- | ------------------------ | ----------------- | ------------------ |
 * | null                 | null                  | false                    | product.selling   | product.discount   |
 * | 1200                 | null                  | false                    | 1200              | product.discount   |
 * | null                 | null                  | true                     | product.selling   | none               |
 * | null                 | 900                   | false                    | product.selling   | 900                |
 * | 1200                 | 900                   | true                     | 1200              | none               |
 *
 * The customer pays `discount ?? selling`. A discount is only honoured when it
 * is lower than the selling price it applies to, so a stale variant discount
 * can never make a product more expensive than its own list price.
 *
 * These rules are deliberately small and pure: the commands that write prices,
 * the pickers that offer them, the product detail page and the ecommerce API all
 * call this module instead of re-implementing the precedence.
 */

type Money = Prisma.Decimal | string | number | null | undefined;

export type PricingProduct = {
  sellingPrice: Money;
  discountPrice: Money;
};

export type PricingVariant = {
  sellingPrice?: Money;
  discountPrice?: Money;
  discountDisabled?: boolean | null;
} | null | undefined;

export type EffectivePricing = {
  /** The list price shown struck through on a storefront. */
  listPrice: Prisma.Decimal;
  /** What the variant sells for before any discount. */
  sellingPrice: Prisma.Decimal;
  /** The discount actually applied, or null. */
  discountPrice: Prisma.Decimal | null;
  /** What the customer pays: `discountPrice ?? sellingPrice`. */
  effectivePrice: Prisma.Decimal;
  /** True when the selling price came from the product rather than the variant. */
  sellingInherited: boolean;
  /** True when the discount came from the product rather than the variant. */
  discountInherited: boolean;
  /** True when the variant deliberately switched an inherited discount off. */
  discountSuppressed: boolean;
};

/** Parses money into a Decimal, treating blank input as "not set". */
export function money(value: Money): Prisma.Decimal | null {
  if (value === null || value === undefined || value === '') return null;
  // Domain code cannot import the Prisma client at runtime (R4-domain-purity),
  // so a Decimal is recognised structurally: the only object money accepts.
  if (typeof value === 'object') return value;
  return dec(value);
}

/**
 * Resolves the prices a variant sells at, given the product's base prices and
 * the variant's optional overrides.
 */
export function resolveEffectivePricing(product: PricingProduct, variant?: PricingVariant): EffectivePricing {
  const productSelling = money(product.sellingPrice) ?? dec(0);
  const productDiscount = money(product.discountPrice);

  const variantSelling = money(variant?.sellingPrice);
  const selling = variantSelling ?? productSelling;

  const suppressed = Boolean(variant?.discountDisabled);
  const variantDiscount = money(variant?.discountPrice);
  const candidate = suppressed ? null : variantDiscount ?? productDiscount;
  // A discount at or above the selling price is not a discount.
  const discount = candidate && candidate.lessThan(selling) ? candidate : null;

  return {
    listPrice: selling,
    sellingPrice: selling,
    discountPrice: discount,
    effectivePrice: discount ?? selling,
    sellingInherited: variantSelling === null,
    discountInherited: !suppressed && variantDiscount === null,
    discountSuppressed: suppressed,
  };
}

/**
 * The price projections written to `StockItem`.
 *
 * Stock items exist so orders, purchases and the storefront can read a price
 * without joining the product, but they are *projections*: every write path
 * derives them here so they cannot drift from the authoritative product/variant
 * values.
 */
export function stockItemPriceProjection(product: PricingProduct, variant?: PricingVariant) {
  const pricing = resolveEffectivePricing(product, variant);
  return {
    listPrice: pricing.listPrice,
    sellingPrice: pricing.sellingPrice,
    discountPrice: pricing.discountPrice,
  };
}

/**
 * True when a variant's overrides are consistent with the product's prices —
 * used by the product form to explain inherited values and by commands to avoid
 * writing redundant rows.
 */
export function isVariantPricingInherited(variant: PricingVariant): boolean {
  return money(variant?.sellingPrice) === null && money(variant?.discountPrice) === null && !variant?.discountDisabled;
}
