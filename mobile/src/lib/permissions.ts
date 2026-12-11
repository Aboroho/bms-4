/**
 * Permission helpers.
 *
 * Mirrors the web app's model: administrators bypass every check; everyone
 * else needs the exact grant. `me.permissions` comes from `/api/v1/queries/me`.
 */

export type PermissionKey =
  | 'products.view' | 'products.create' | 'products.edit' | 'products.archive' | 'products.restore' | 'products.delete'
  | 'costs.view' | 'catalog_settings.manage'
  | 'inventory.view' | 'inventory.adjust' | 'inventory.override'
  | 'transfers.view' | 'transfers.create' | 'transfers.receive'
  | 'purchases.view' | 'purchases.create' | 'purchases.edit' | 'purchases.cancel' | 'purchases.receive' | 'purchases.receive_over'
  | 'suppliers.view' | 'suppliers.manage'
  | 'customers.view' | 'customers.create' | 'customers.edit' | 'customers.archive' | 'customers.restore' | 'customers.delete'
  | 'orders.view' | 'orders.create' | 'orders.edit' | 'orders.edit_price' | 'orders.confirm' | 'orders.hold' | 'orders.cancel'
  | 'orders.delete' | 'orders.courier' | 'orders.dispatch' | 'orders.status.override' | 'orders.status_override'
  | 'orders.edit_after_dispatch' | 'orders.stock_override'
  | 'returns.manage' | 'returns.inspect' | 'exchanges.manage' | 'exchanges.goods_receipt_override'
  | 'refunds.record' | 'refunds.manage' | 'refunds.override'
  | 'payments.view' | 'payments.sync' | 'payments.create' | 'payments.match'
  | 'reports.view' | 'reports.export' | 'reports.profit'
  | 'users.manage' | 'roles.manage' | 'employees.manage' | 'settings.manage' | 'activity.view';

export type PermissionSubject = {
  role?: { isAdministrator?: boolean } | null;
  permissions?: string[] | null;
} | null | undefined;

/** True when the subject may perform `key` (admins bypass all checks). */
export function can(subject: PermissionSubject, key: PermissionKey): boolean {
  if (!subject) return false;
  if (subject.role?.isAdministrator) return true;
  const permissions = subject.permissions ?? [];
  if (permissions.includes(key)) return true;
  // Legacy underscore key still counts as the dotted status-override grant.
  return key === 'orders.status.override' && permissions.includes('orders.status_override');
}

/** True when the subject holds at least one of `keys`. */
export function canAny(subject: PermissionSubject, keys: PermissionKey[]): boolean {
  return keys.some((key) => can(subject, key));
}

/** True when the subject holds every listed permission. */
export function canAll(subject: PermissionSubject, keys: PermissionKey[]): boolean {
  return keys.every((key) => can(subject, key));
}

/**
 * Permission catalogue for the role editor: every grantable key with the label
 * and group the API's role payloads use. Kept in sync with the permission set
 * the `me` query returns.
 */
export type PermissionCatalogEntry = { key: PermissionKey; label: string; group: string };

export const PERMISSION_CATALOG: PermissionCatalogEntry[] = [
  { key: 'products.view', label: 'View products', group: 'Catalogue' },
  { key: 'products.create', label: 'Create products', group: 'Catalogue' },
  { key: 'products.edit', label: 'Edit products & variants', group: 'Catalogue' },
  { key: 'products.archive', label: 'Archive products', group: 'Catalogue' },
  { key: 'products.restore', label: 'Restore archived products', group: 'Catalogue' },
  { key: 'products.delete', label: 'Permanently delete products', group: 'Catalogue' },
  { key: 'costs.view', label: 'View purchase costs & valuation', group: 'Catalogue' },
  { key: 'catalog_settings.manage', label: 'Manage categories, brands & attributes', group: 'Catalogue' },
  { key: 'inventory.view', label: 'View inventory & movements', group: 'Inventory' },
  { key: 'inventory.adjust', label: 'Adjust inventory', group: 'Inventory' },
  { key: 'inventory.override', label: 'Override negative stock', group: 'Inventory' },
  { key: 'transfers.view', label: 'View transfers', group: 'Inventory' },
  { key: 'transfers.create', label: 'Create & send transfers', group: 'Inventory' },
  { key: 'transfers.receive', label: 'Receive transfers', group: 'Inventory' },
  { key: 'purchases.view', label: 'View purchases', group: 'Purchasing' },
  { key: 'purchases.create', label: 'Create purchases', group: 'Purchasing' },
  { key: 'purchases.edit', label: 'Edit purchases', group: 'Purchasing' },
  { key: 'purchases.cancel', label: 'Cancel purchases', group: 'Purchasing' },
  { key: 'purchases.receive', label: 'Receive purchase stock', group: 'Purchasing' },
  { key: 'purchases.receive_over', label: 'Receive above ordered quantity', group: 'Purchasing' },
  { key: 'suppliers.view', label: 'View suppliers', group: 'Purchasing' },
  { key: 'suppliers.manage', label: 'Create, edit and archive suppliers', group: 'Purchasing' },
  { key: 'customers.view', label: 'View customers', group: 'Customers' },
  { key: 'customers.create', label: 'Create customers', group: 'Customers' },
  { key: 'customers.edit', label: 'Edit customers', group: 'Customers' },
  { key: 'customers.archive', label: 'Archive customers', group: 'Customers' },
  { key: 'customers.restore', label: 'Restore archived customers', group: 'Customers' },
  { key: 'customers.delete', label: 'Delete customers', group: 'Customers' },
  { key: 'orders.view', label: 'View orders', group: 'Orders' },
  { key: 'orders.create', label: 'Create orders', group: 'Orders' },
  { key: 'orders.edit', label: 'Edit orders', group: 'Orders' },
  { key: 'orders.edit_price', label: 'Override line/order prices', group: 'Orders' },
  { key: 'orders.confirm', label: 'Confirm orders', group: 'Orders' },
  { key: 'orders.hold', label: 'Put orders on hold', group: 'Orders' },
  { key: 'orders.cancel', label: 'Cancel orders', group: 'Orders' },
  { key: 'orders.delete', label: 'Permanently delete cancelled orders', group: 'Orders' },
  { key: 'orders.courier', label: 'Send orders to courier', group: 'Orders' },
  { key: 'orders.dispatch', label: 'Mark orders dispatched', group: 'Orders' },
  { key: 'orders.status.override', label: 'Override internal order status', group: 'Orders' },
  { key: 'orders.edit_after_dispatch', label: 'Edit orders after dispatch', group: 'Orders' },
  { key: 'orders.stock_override', label: 'Confirm orders despite stock shortage', group: 'Orders' },
  { key: 'returns.manage', label: 'Start & receive returns', group: 'Returns' },
  { key: 'returns.inspect', label: 'Inspect returned goods', group: 'Returns' },
  { key: 'exchanges.manage', label: 'Create exchanges', group: 'Returns' },
  { key: 'exchanges.goods_receipt_override', label: 'Reverse exchanged-goods receipt', group: 'Returns' },
  { key: 'refunds.record', label: 'Record refunds', group: 'Returns' },
  { key: 'refunds.manage', label: 'Edit or delete refunds', group: 'Returns' },
  { key: 'refunds.override', label: 'Refund above collected amount', group: 'Returns' },
  { key: 'payments.view', label: 'View courier payments', group: 'Payments' },
  { key: 'payments.sync', label: 'Sync courier payments', group: 'Payments' },
  { key: 'payments.create', label: 'Enter payments manually', group: 'Payments' },
  { key: 'payments.match', label: 'Match payments to orders', group: 'Payments' },
  { key: 'reports.view', label: 'View reports', group: 'Insight' },
  { key: 'reports.export', label: 'Export reports & CSV', group: 'Insight' },
  { key: 'reports.profit', label: 'View profit & loss figures', group: 'Insight' },
  { key: 'users.manage', label: 'Manage users', group: 'Administration' },
  { key: 'roles.manage', label: 'Manage roles & permissions', group: 'Administration' },
  { key: 'employees.manage', label: 'Manage employees', group: 'Administration' },
  { key: 'settings.manage', label: 'Manage settings', group: 'Administration' },
  { key: 'activity.view', label: 'View activity history', group: 'Administration' },
];
