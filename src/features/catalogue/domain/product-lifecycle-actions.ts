/**
 * Which lifecycle actions a product may offer, and to whom.
 *
 * The Product List's three-dot menu and the Product Detail action menu both
 * need this answer, and they had drifted apart: the detail page offered
 * Archive and Restore, the list offered only Activate and Deactivate, and an
 * ARCHIVED product in the list offered nothing at all — even to a user holding
 * `products.restore`, the permission whose own description is "Bring archived
 * products back into the catalogue".
 *
 * Keeping the rule here, as pure data over the two existing permissions, means
 * both menus agree and the answer can be tested without a browser. No new
 * permission keys are introduced: Activate and Restore are both governed by
 * `products.restore`, Deactivate and Archive by `products.archive`, exactly as
 * the server actions already enforce.
 *
 *   ACTIVE   → Deactivate (products.archive), Archive (products.archive)
 *   INACTIVE → Activate   (products.restore), Archive (products.archive)
 *   ARCHIVED → Restore    (products.restore)
 *
 * `activateProduct` deliberately no-ops on anything that is not INACTIVE, so an
 * archived product is restored by the separate restore command rather than by
 * Activate; that is why the two are listed separately rather than collapsed.
 */

export type ProductLifecycleStatus = 'ACTIVE' | 'INACTIVE' | 'ARCHIVED';

export type ProductLifecycleActionId = 'activate' | 'deactivate' | 'archive' | 'restore';

export type ProductLifecyclePermissions = {
  /** `products.archive` — may take a product out of the active catalogue. */
  canArchive: boolean;
  /** `products.restore` — may bring a product back into the catalogue. */
  canRestore: boolean;
};

export type ProductLifecycleAction = {
  id: ProductLifecycleActionId;
  label: string;
  /** True for actions that remove the product from day-to-day use. */
  destructive: boolean;
};

/**
 * The lifecycle actions this product offers this user, in the order they should
 * appear. Empty when the product is in a status the user may not change, or when
 * they hold neither permission.
 */
export function productLifecycleActions(
  status: ProductLifecycleStatus,
  { canArchive, canRestore }: ProductLifecyclePermissions,
): ProductLifecycleAction[] {
  const actions: ProductLifecycleAction[] = [];

  if (status === 'ACTIVE' && canArchive) {
    actions.push({ id: 'deactivate', label: 'Deactivate', destructive: false });
  }
  if (status === 'INACTIVE' && canRestore) {
    actions.push({ id: 'activate', label: 'Activate', destructive: false });
  }
  if (status === 'ARCHIVED' && canRestore) {
    actions.push({ id: 'restore', label: 'Restore', destructive: false });
  }
  // Archiving is available from both live statuses, never from Archived itself.
  if (status !== 'ARCHIVED' && canArchive) {
    actions.push({ id: 'archive', label: 'Archive', destructive: true });
  }

  return actions;
}

/** True when the three-dot menu has any lifecycle entry to show at all. */
export function hasLifecycleActions(
  status: ProductLifecycleStatus,
  permissions: ProductLifecyclePermissions,
): boolean {
  return productLifecycleActions(status, permissions).length > 0;
}
