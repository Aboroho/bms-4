import 'server-only';
import type { Actor, ProductDetail } from '../../application/queries/product-detail';

/** Strips cost fields for users without `costs.view`. */
export function redactCosts(product: ProductDetail, showCosts: boolean): ProductDetail {
  if (showCosts) return product;
  return {
    ...product,
    variants: product.variants.map((variant) => ({ ...variant, cost: null })),
  };
}

export function costVisible(user: Actor): boolean {
  return requiresCostVisibility(user);
}

export function requiresCostVisibility(user: Actor): boolean {
  if (user.isAdministrator) return true;
  return user.permissions ? user.permissions.has('costs.view') : false;
}
