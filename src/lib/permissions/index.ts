/**
 * Permission catalogue.
 *
 * Permission keys are stored as strings (Role -> RolePermission -> Permission)
 * and checked through `requirePermission` in every server action, route handler
 * and background job. The UI may hide what a user cannot do, but the backend is
 * the enforcement point.
 *
 * The order/inventory policy requires a granular permission for every operation
 * that can move stock or change a status, including explicit permissions for
 * each line-item status change and for exceptional overrides.
 */
export type PermissionKey =
  // Catalogue
  | 'products.view'
  | 'products.create'
  | 'products.edit'
  | 'products.archive'
  | 'products.restore'
  | 'products.delete'
  | 'costs.view'
  | 'catalog_settings.manage'
  | 'price_tags.print'
  // Inventory
  | 'inventory.view'
  | 'inventory.cost.view'
  | 'inventory.movements.view'
  | 'inventory.adjust.create'
  | 'inventory.adjust.post'
  | 'inventory.adjust.reverse'
  | 'inventory.adjust.approve'
  | 'inventory.transfer.create'
  | 'inventory.transfer.reverse'
  | 'inventory.transfer.view'
  | 'inventory.reconcile'
  // Purchasing
  | 'purchases.view'
  | 'purchases.create'
  | 'purchases.receive'
  | 'purchases.complete'
  | 'purchases.edit'
  | 'vendors.view'
  | 'vendors.manage'
  // Orders — lifecycle
  | 'orders.view'
  | 'orders.create'
  | 'orders.edit'
  | 'orders.edit_price'
  | 'orders.delete'
  // Line-item status permissions, one per permitted target status
  | 'orders.status.confirm'
  | 'orders.status.preorder'
  | 'orders.status.hold'
  | 'orders.status.ready_to_dispatch'
  | 'orders.status.dispatch'
  | 'orders.status.deliver'
  | 'orders.status.return_processing'
  | 'orders.status.return_received'
  | 'orders.status.exchange_processing'
  | 'orders.status.exchanged'
  | 'orders.status.damaged'
  | 'orders.status.lost'
  | 'orders.status.cancel'
  | 'orders.status.reopen'
  // Exceptional
  | 'orders.status.override'
  // Courier
  | 'orders.courier.book'
  | 'orders.courier.cancel'
  | 'orders.courier.view'
  | 'courier.settings.manage'
  // Exchanges
  | 'exchanges.create'
  | 'exchanges.cancel'
  | 'exchanges.complete'
  // Customers
  | 'customers.view'
  | 'customers.create'
  | 'customers.edit'
  | 'customers.archive'
  | 'customers.restore'
  | 'customers.delete'
  // Administration
  | 'users.manage'
  | 'roles.manage'
  | 'employees.manage'
  | 'settings.manage'
  | 'activity.view'
  | 'stores.manage'
  | 'invoices.print'
  | 'pos.settings';

export type PermissionDefinition = {
  key: PermissionKey;
  label: string;
  group: string;
  adminOnly: boolean;
};

export const PERMISSIONS: PermissionDefinition[] = [
  // Catalogue
  { key: 'products.view', label: 'View products', group: 'Catalogue', adminOnly: false },
  { key: 'products.create', label: 'Create products', group: 'Catalogue', adminOnly: false },
  { key: 'products.edit', label: 'Edit products & variants', group: 'Catalogue', adminOnly: false },
  { key: 'products.archive', label: 'Archive products', group: 'Catalogue', adminOnly: false },
  { key: 'products.restore', label: 'Restore archived products', group: 'Catalogue', adminOnly: false },
  { key: 'products.delete', label: 'Permanently delete products', group: 'Catalogue', adminOnly: true },
  { key: 'costs.view', label: 'View variant costs & valuation', group: 'Catalogue', adminOnly: false },
  { key: 'price_tags.print', label: 'Print price tags', group: 'Catalogue', adminOnly: false },
  { key: 'catalog_settings.manage', label: 'Manage categories, brands & attributes', group: 'Catalogue', adminOnly: false },

  // Inventory
  { key: 'inventory.view', label: 'View inventory balances', group: 'Inventory', adminOnly: false },
  { key: 'inventory.cost.view', label: 'View inventory cost information', group: 'Inventory', adminOnly: false },
  { key: 'inventory.movements.view', label: 'View inventory movement history', group: 'Inventory', adminOnly: false },
  { key: 'inventory.adjust.create', label: 'Create inventory adjustments', group: 'Inventory', adminOnly: false },
  { key: 'inventory.adjust.post', label: 'Post inventory adjustments', group: 'Inventory', adminOnly: false },
  { key: 'inventory.adjust.approve', label: 'Approve inventory adjustments', group: 'Inventory', adminOnly: true },
  { key: 'inventory.adjust.reverse', label: 'Reverse posted adjustments', group: 'Inventory', adminOnly: true },
  { key: 'inventory.transfer.create', label: 'Create store transfers', group: 'Inventory', adminOnly: false },
  { key: 'inventory.transfer.reverse', label: 'Reverse store transfers', group: 'Inventory', adminOnly: true },
  { key: 'inventory.transfer.view', label: 'View store transfers', group: 'Inventory', adminOnly: false },
  { key: 'inventory.reconcile', label: 'Run inventory reconciliation', group: 'Inventory', adminOnly: true },

  // Purchasing
  { key: 'purchases.view', label: 'View purchases', group: 'Purchasing', adminOnly: false },
  { key: 'purchases.create', label: 'Create purchases', group: 'Purchasing', adminOnly: false },
  { key: 'purchases.edit', label: 'Edit pending purchases', group: 'Purchasing', adminOnly: false },
  { key: 'purchases.receive', label: 'Receive purchase stock', group: 'Purchasing', adminOnly: false },
  { key: 'purchases.complete', label: 'Complete purchases (write off pending as lost)', group: 'Purchasing', adminOnly: true },
  { key: 'vendors.view', label: 'View vendors', group: 'Purchasing', adminOnly: false },
  { key: 'vendors.manage', label: 'Create, edit and archive vendors', group: 'Purchasing', adminOnly: false },

  // Orders
  { key: 'orders.view', label: 'View orders', group: 'Orders', adminOnly: false },
  { key: 'orders.create', label: 'Create orders', group: 'Orders', adminOnly: false },
  { key: 'orders.edit', label: 'Edit orders before dispatch', group: 'Orders', adminOnly: false },
  { key: 'orders.edit_price', label: 'Override line and order prices', group: 'Orders', adminOnly: false },
  { key: 'orders.delete', label: 'Permanently delete empty cancelled orders', group: 'Orders', adminOnly: true },
  { key: 'orders.status.confirm', label: 'Move lines to Confirmed', group: 'Order status', adminOnly: false },
  { key: 'orders.status.preorder', label: 'Move lines to Pre-order', group: 'Order status', adminOnly: false },
  { key: 'orders.status.hold', label: 'Move lines to On hold', group: 'Order status', adminOnly: false },
  { key: 'orders.status.ready_to_dispatch', label: 'Mark lines Ready to dispatch', group: 'Order status', adminOnly: true },
  { key: 'orders.status.dispatch', label: 'Mark lines Dispatched after handover', group: 'Order status', adminOnly: false },
  { key: 'orders.status.deliver', label: 'Record delivered quantities', group: 'Order status', adminOnly: false },
  { key: 'orders.status.return_processing', label: 'Start return processing', group: 'Order status', adminOnly: false },
  { key: 'orders.status.return_received', label: 'Accept returned quantities', group: 'Order status', adminOnly: false },
  { key: 'orders.status.exchange_processing', label: 'Complete exchange processing', group: 'Order status', adminOnly: true },
  { key: 'orders.status.exchanged', label: 'Accept exchanged original quantities', group: 'Order status', adminOnly: false },
  { key: 'orders.status.damaged', label: 'Classify quantities as damaged', group: 'Order status', adminOnly: false },
  { key: 'orders.status.lost', label: 'Classify quantities as lost', group: 'Order status', adminOnly: false },
  { key: 'orders.status.cancel', label: 'Cancel line quantities', group: 'Order status', adminOnly: false },
  { key: 'orders.status.reopen', label: 'Reopen cancelled orders', group: 'Order status', adminOnly: false },
  { key: 'orders.status.override', label: 'Exceptional status override', group: 'Order status', adminOnly: true },
  { key: 'invoices.print', label: 'Print invoices', group: 'Orders', adminOnly: false },

  // Courier
  { key: 'orders.courier.view', label: 'View courier bookings & events', group: 'Courier', adminOnly: false },
  { key: 'orders.courier.book', label: 'Book orders with the courier', group: 'Courier', adminOnly: false },
  { key: 'orders.courier.cancel', label: 'Cancel a courier booking', group: 'Courier', adminOnly: true },
  { key: 'courier.settings.manage', label: 'Manage courier credentials & webhooks', group: 'Courier', adminOnly: true },

  // Exchanges
  { key: 'exchanges.create', label: 'Create exchange orders', group: 'Exchanges', adminOnly: false },
  { key: 'exchanges.cancel', label: 'Cancel exchange orders', group: 'Exchanges', adminOnly: false },
  { key: 'exchanges.complete', label: 'Complete exchanges', group: 'Exchanges', adminOnly: false },

  // Customers
  { key: 'customers.view', label: 'View customers', group: 'Customers', adminOnly: false },
  { key: 'customers.create', label: 'Create customers', group: 'Customers', adminOnly: false },
  { key: 'customers.edit', label: 'Edit customers', group: 'Customers', adminOnly: false },
  { key: 'customers.archive', label: 'Archive customers', group: 'Customers', adminOnly: false },
  { key: 'customers.restore', label: 'Restore archived customers', group: 'Customers', adminOnly: false },
  { key: 'customers.delete', label: 'Permanently delete customers', group: 'Customers', adminOnly: true },

  // Administration
  { key: 'users.manage', label: 'Manage users', group: 'Administration', adminOnly: false },
  { key: 'roles.manage', label: 'Manage roles & permissions', group: 'Administration', adminOnly: false },
  { key: 'employees.manage', label: 'Manage employees', group: 'Administration', adminOnly: false },
  { key: 'settings.manage', label: 'Manage settings', group: 'Administration', adminOnly: false },
  { key: 'stores.manage', label: 'Manage stores & warehouses', group: 'Administration', adminOnly: false },
  { key: 'pos.settings', label: 'Manage print settings', group: 'Administration', adminOnly: false },
  { key: 'activity.view', label: 'View activity history', group: 'Administration', adminOnly: false },
];

export const ALL_PERMISSION_KEYS = PERMISSIONS.map((p) => p.key);

export const ADMIN_ONLY_PERMISSIONS = new Set<PermissionKey>(
  PERMISSIONS.filter((p) => p.adminOnly).map((p) => p.key),
);

export const PERMISSION_GROUPS = Array.from(new Set(PERMISSIONS.map((p) => p.group)));

const PERMISSION_BY_KEY = new Map(PERMISSIONS.map((permission) => [permission.key, permission]));

/** Human label for a stored permission key; unknown keys are humanised. */
export function permissionLabel(key: string): string {
  const known = PERMISSION_BY_KEY.get(key as PermissionKey);
  if (known) return known.label;
  const [group, action] = key.split('.');
  const words = (action ?? group ?? key).replace(/_/g, ' ').replace(/\./g, ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export function permissionGroup(key: string): string {
  return PERMISSION_BY_KEY.get(key as PermissionKey)?.group ?? 'Other';
}

export type PermissionSet = ReadonlySet<PermissionKey>;

export function hasPermission(permissions: PermissionSet | string[], key: PermissionKey): boolean {
  const keys = Array.isArray(permissions) ? permissions : [...permissions];
  return keys.includes(key);
}

export function hasAnyPermission(permissions: PermissionSet | string[], keys: PermissionKey[]): boolean {
  return keys.some((k) => hasPermission(permissions, k));
}

/** Default permissions for a new non-admin role (view-only starter set). */
export const DEFAULT_ROLE_PERMISSIONS: PermissionKey[] = [
  'products.view',
  'inventory.view',
  'orders.view',
  'customers.view',
  'purchases.view',
  'inventory.transfer.view',
];
