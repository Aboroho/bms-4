import 'server-only';
import type { Actor, ProductDetail } from '../../application/queries/product-detail';

/**
 * Cost visibility and cost editing are two different rights.
 *
 * `costs.view` lets someone read what an item costs; `costs.edit` lets them
 * change it. They used to be the same permission, which meant a role that was
 * trusted with cost *information* could silently rewrite the cost that every
 * future order snapshots. Keeping them apart lets a storekeeper see costs on a
 * purchase while the buying decision stays with the manager.
 *
 * Both helpers are server-side only and are applied to the query projection and
 * to every command — hiding a button is never the protection.
 */

/** Strips cost fields for users without `costs.view`. */
export function redactCosts(product: ProductDetail, showCosts: boolean): ProductDetail {
  if (showCosts) return product;
  return {
    ...product,
    stockItems: product.stockItems.map((item) => ({ ...item, currentCost: null })),
    // The variant projection carries its stock item too, so redaction has to
    // reach it — a cost hidden in one shape and present in another is not hidden.
    variants: product.variants.map((variant) => ({
      ...variant,
      stockItem: variant.stockItem ? { ...variant.stockItem, currentCost: null } : variant.stockItem,
    })),
  };
}

export function costVisible(user: Actor): boolean {
  return requiresCostVisibility(user);
}

/** True when the actor may read current cost. */
export function requiresCostVisibility(user: Actor): boolean {
  if (user.isAdministrator) return true;
  return user.permissions ? user.permissions.has('costs.view') : false;
}

/** True when the actor may change current cost. */
export function canEditCosts(user: Actor): boolean {
  if (user.isAdministrator) return true;
  return user.permissions ? user.permissions.has('costs.edit') : false;
}
