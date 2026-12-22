/**
 * Permission catalogue. Permission keys are stored as strings in the database
 * (Role -> RolePermission -> Permission) and checked through `requirePermission`.
 * Group + adminOnly flags drive the role editor matrix.
 */
export type PermissionKey =
  | 'products.view'
  | 'products.create'
  | 'products.edit'
  | 'products.archive'
  | 'products.restore'
  | 'products.delete'
  | 'costs.view'
  | 'costs.edit'
  | 'catalog_settings.manage'
  | 'inventory.view'
  | 'inventory.stock.view'
  | 'inventory.racks.view'
  | 'inventory.racks.manage'
  | 'inventory.racks.in'
  | 'inventory.racks.out'
  | 'inventory.racks.transfer'
  | 'inventory.adjust'
  | 'inventory.adjust.approve'
  | 'inventory.adjust.reverse'
  | 'inventory.override'
  | 'inventory.movements.view'
  | 'inventory.cost.view'
  | 'inventory.reconcile'
  | 'inventory.ready_parcel.view'
  | 'inventory.ready_parcel.start'
  | 'inventory.ready_parcel.update'
  | 'inventory.ready_parcel.confirm'
  | 'inventory.ready_parcel.discard'
  | 'transfers.view'
  | 'transfers.create'
  | 'transfers.reverse'
  | 'purchases.view'
  | 'purchases.create'
  | 'purchases.edit'
  | 'purchases.cancel'
  | 'purchases.receive'
  | 'purchases.complete'
  | 'purchases.extra_received'
  | 'suppliers.view'
  | 'suppliers.manage'
  | 'customers.view'
  | 'customers.create'
  | 'customers.edit'
  | 'customers.archive'
  | 'customers.restore'
  | 'customers.delete'
  | 'orders.view'
  | 'orders.create'
  | 'orders.edit'
  | 'orders.edit_price'
  | 'orders.labels.manage'
  | 'orders.confirm'
  | 'orders.hold'
  | 'orders.cancel'
  | 'orders.delete'
  | 'orders.courier'
  | 'orders.mark_dispatched'
  | 'orders.book_courier'
  | 'orders.status.override'
  /** Legacy database key retained for existing role grants; new grants use the dotted key. */
  | 'orders.status_override'
  | 'orders.edit_after_dispatch'
  | 'orders.stock_override'
  | 'returns.manage'
  | 'returns.inspect'
  | 'returns.process'
  | 'returns.delivery_result'
  | 'returns.outcome'
  | 'exchanges.manage'
  | 'exchanges.goods_receipt_override'
  | 'refunds.record'
  | 'refunds.manage'
  | 'refunds.override'
  | 'payments.view'
  | 'payments.sync'
  | 'payments.create'
  | 'payments.match'
  | 'payments.batches.view'
  | 'payments.batches.create'
  | 'payments.batches.manage'
  | 'expenses.view'
  | 'expenses.create'
  | 'expenses.edit'
  | 'expenses.delete'
  | 'accounting_batches.view'
  | 'accounting_batches.create'
  | 'accounting_batches.finalize'
  | 'accounting_batches.revert'
  | 'accounting_batches.delete'
  | 'reports.view'
  | 'reports.export'
  | 'reports.profit'
  | 'audit.accounting'
  | 'users.manage'
  | 'roles.manage'
  | 'employees.manage'
  | 'settings.manage'
  | 'courier.webhooks.raw'
  | 'activity.view'
  | 'ecommerce.view'
  | 'ecommerce.playground'
  | 'ecommerce.manage'
  | 'ecommerce.keys.manage'
  | 'ecommerce.tracking.view'
  | 'ecommerce.tracking.retry'
  | 'ecommerce.analytics.view'
  | 'ecommerce.attribution.correct'
  | 'price_tags.print'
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
  { key: 'products.delete', label: 'Permanently delete products', group: 'Catalogue', adminOnly: false },
  { key: 'costs.view', label: 'View purchase costs & valuation', group: 'Catalogue', adminOnly: false },
  { key: 'costs.edit', label: 'Set current cost & cost overrides', group: 'Catalogue', adminOnly: false },
  { key: 'price_tags.print', label: 'Print price tags', group: 'Catalogue', adminOnly: false },
  { key: 'catalog_settings.manage', label: 'Manage categories, brands & attributes', group: 'Catalogue', adminOnly: false },

  // Inventory
  { key: 'inventory.view', label: 'View inventory balances', group: 'Inventory', adminOnly: false },
  { key: 'inventory.stock.view', label: 'View Stock', group: 'Inventory', adminOnly: false },
  { key: 'inventory.racks.view', label: 'View rack stock and pending rack work', group: 'Inventory', adminOnly: false },
  { key: 'inventory.racks.manage', label: 'Create, renumber and delete racks', group: 'Inventory', adminOnly: false },
  { key: 'inventory.racks.in', label: 'Move stock to racks (rack-in)', group: 'Inventory', adminOnly: false },
  { key: 'inventory.racks.out', label: 'Remove stock from racks (rack-out)', group: 'Inventory', adminOnly: false },
  { key: 'inventory.racks.transfer', label: 'Move stock between racks', group: 'Inventory', adminOnly: false },
  { key: 'inventory.adjust', label: 'Create & post inventory adjustments', group: 'Inventory', adminOnly: false },
  { key: 'inventory.adjust.approve', label: 'Approve inventory adjustments', group: 'Inventory', adminOnly: false },
  { key: 'inventory.adjust.reverse', label: 'Reverse posted inventory adjustments', group: 'Inventory', adminOnly: false },
  { key: 'inventory.override', label: 'Override negative stock', group: 'Inventory', adminOnly: true },
  { key: 'inventory.movements.view', label: 'View inventory movements', group: 'Inventory', adminOnly: false },
  { key: 'inventory.cost.view', label: 'View inventory cost information', group: 'Inventory', adminOnly: false },
  { key: 'inventory.reconcile', label: 'Run inventory reconciliation', group: 'Inventory', adminOnly: false },
  { key: 'inventory.ready_parcel.view', label: 'View Ready Parcel batches and order details', group: 'Inventory', adminOnly: false },
  { key: 'inventory.ready_parcel.start', label: 'Start Ready Parcel batches', group: 'Inventory', adminOnly: false },
  { key: 'inventory.ready_parcel.update', label: 'Update and resume Ready Parcel batches', group: 'Inventory', adminOnly: false },
  { key: 'inventory.ready_parcel.confirm', label: 'Confirm Ready Parcel batches', group: 'Inventory', adminOnly: false },
  { key: 'inventory.ready_parcel.discard', label: 'Discard unfinished Ready Parcel batches', group: 'Inventory', adminOnly: false },
  { key: 'transfers.view', label: 'View transfers', group: 'Inventory', adminOnly: false },
  { key: 'transfers.create', label: 'Create & post transfers', group: 'Inventory', adminOnly: false },
  { key: 'transfers.reverse', label: 'Reverse posted transfers', group: 'Inventory', adminOnly: true },

  // Purchasing
  { key: 'purchases.view', label: 'View purchases', group: 'Purchasing', adminOnly: false },
  { key: 'purchases.create', label: 'Create purchases', group: 'Purchasing', adminOnly: false },
  { key: 'purchases.edit', label: 'Edit purchases', group: 'Purchasing', adminOnly: false },
  { key: 'purchases.cancel', label: 'Cancel purchases', group: 'Purchasing', adminOnly: false },
  { key: 'purchases.receive', label: 'Receive purchase stock', group: 'Purchasing', adminOnly: false },
  { key: 'purchases.complete', label: 'Complete purchases & record lost stock', group: 'Purchasing', adminOnly: false },
  { key: 'purchases.extra_received', label: 'Record extra received quantity', group: 'Purchasing', adminOnly: false },
  { key: 'suppliers.view', label: 'View suppliers', group: 'Purchasing', adminOnly: false },
  { key: 'suppliers.manage', label: 'Create, edit and archive suppliers', group: 'Purchasing', adminOnly: false },

  // Customers
  { key: 'customers.view', label: 'View customers', group: 'Customers', adminOnly: false },
  { key: 'customers.create', label: 'Create customers', group: 'Customers', adminOnly: false },
  { key: 'customers.edit', label: 'Edit customers', group: 'Customers', adminOnly: false },
  { key: 'customers.archive', label: 'Archive customers', group: 'Customers', adminOnly: false },
  { key: 'customers.restore', label: 'Restore archived customers', group: 'Customers', adminOnly: false },
  { key: 'customers.delete', label: 'Delete customers', group: 'Customers', adminOnly: false },

  // Orders
  { key: 'orders.view', label: 'View orders', group: 'Orders', adminOnly: false },
  { key: 'orders.create', label: 'Create orders', group: 'Orders', adminOnly: false },
  { key: 'orders.edit', label: 'Edit orders', group: 'Orders', adminOnly: false },
  { key: 'orders.edit_price', label: 'Override line/order prices', group: 'Orders', adminOnly: false },
  { key: 'orders.labels.manage', label: 'Add and remove manual order labels', group: 'Orders', adminOnly: false },
  { key: 'orders.confirm', label: 'Confirm orders', group: 'Orders', adminOnly: false },
  { key: 'orders.hold', label: 'Put orders on hold', group: 'Orders', adminOnly: false },
  { key: 'orders.cancel', label: 'Cancel orders', group: 'Orders', adminOnly: false },
  // Permanent removal of a cancelled order. Deliberately separate from cancel.
  { key: 'orders.delete', label: 'Permanently delete cancelled orders', group: 'Orders', adminOnly: false },
  { key: 'orders.courier', label: 'Send orders to courier', group: 'Orders', adminOnly: false },
  { key: 'orders.mark_dispatched', label: 'Mark orders dispatched after courier handover', group: 'Orders', adminOnly: false },
  { key: 'orders.book_courier', label: 'Book courier parcels', group: 'Orders', adminOnly: false },
  { key: 'orders.status.override', label: 'Override internal order status', group: 'Orders', adminOnly: false },
  { key: 'orders.edit_after_dispatch', label: 'Edit orders after dispatch', group: 'Orders', adminOnly: true },
  { key: 'orders.stock_override', label: 'Confirm orders despite stock shortage', group: 'Orders', adminOnly: true },
  { key: 'invoices.print', label: 'Print invoices', group: 'Orders', adminOnly: false },

  // Returns & exchanges
  { key: 'returns.manage', label: 'Manage return & delivery workspace', group: 'Returns', adminOnly: false },
  { key: 'returns.inspect', label: 'Inspect returned goods', group: 'Returns', adminOnly: false },
  { key: 'returns.process', label: 'Send quantities into return processing', group: 'Returns', adminOnly: false },
  { key: 'returns.delivery_result', label: 'Record delivered / return-processing outcomes', group: 'Returns', adminOnly: false },
  { key: 'returns.outcome', label: 'Accept, damage or lose returned goods', group: 'Returns', adminOnly: false },
  { key: 'exchanges.manage', label: 'Manage exchange workflow', group: 'Returns', adminOnly: false },
  { key: 'exchanges.goods_receipt_override', label: 'Reverse exchanged-goods receipt', group: 'Returns', adminOnly: true },
  { key: 'refunds.record', label: 'Record refunds', group: 'Returns', adminOnly: false },
  { key: 'refunds.manage', label: 'Edit or delete refunds', group: 'Returns', adminOnly: false },
  { key: 'refunds.override', label: 'Refund above collected amount', group: 'Returns', adminOnly: true },

  // Payments
  { key: 'payments.view', label: 'View courier payments', group: 'Payments', adminOnly: false },
  { key: 'payments.sync', label: 'Resync courier payments', group: 'Payments', adminOnly: false },
  { key: 'payments.create', label: 'Enter courier payment references', group: 'Payments', adminOnly: false },
  { key: 'payments.match', label: 'Match courier payments to orders', group: 'Payments', adminOnly: false },
  { key: 'payments.batches.view', label: 'View payment batches', group: 'Payment Batches', adminOnly: false },
  { key: 'payments.batches.create', label: 'Create payment batches', group: 'Payment Batches', adminOnly: false },
  { key: 'payments.batches.manage', label: 'Re-sync, edit or delete open payment batches', group: 'Payment Batches', adminOnly: false },
  { key: 'expenses.view', label: 'View expenses', group: 'Expenses', adminOnly: false },
  { key: 'expenses.create', label: 'Create expenses', group: 'Expenses', adminOnly: false },
  { key: 'expenses.edit', label: 'Edit expenses', group: 'Expenses', adminOnly: false },
  { key: 'expenses.delete', label: 'Delete expenses', group: 'Expenses', adminOnly: false },
  { key: 'accounting_batches.view', label: 'View accounting batches', group: 'Accounting Batches', adminOnly: false },
  { key: 'accounting_batches.create', label: 'Create accounting batches', group: 'Accounting Batches', adminOnly: false },
  { key: 'accounting_batches.finalize', label: 'Finalize accounting batches', group: 'Accounting Batches', adminOnly: false },
  { key: 'accounting_batches.revert', label: 'Revert accounted batches (elevated)', group: 'Accounting Batches', adminOnly: true },
  { key: 'accounting_batches.delete', label: 'Delete unaccounted accounting batches', group: 'Accounting Batches', adminOnly: false },

  // Insight
  { key: 'reports.view', label: 'View reports', group: 'Insight', adminOnly: false },
  { key: 'reports.export', label: 'Export reports & CSV', group: 'Insight', adminOnly: false },
  { key: 'reports.profit', label: 'View profit & loss figures', group: 'Insight', adminOnly: false },
  { key: 'audit.accounting', label: 'View financial summary & accounting audit', group: 'Insight', adminOnly: false },

  // Administration
  { key: 'users.manage', label: 'Manage users', group: 'Administration', adminOnly: false },
  { key: 'roles.manage', label: 'Manage roles & permissions', group: 'Administration', adminOnly: false },
  { key: 'employees.manage', label: 'Manage employees', group: 'Administration', adminOnly: false },
  { key: 'settings.manage', label: 'Manage settings', group: 'Administration', adminOnly: false },
  // Raw courier webhook bodies, headers and provider payloads. Deliberately
  // separate from ordinary settings access: an operator who reviews courier
  // activity must not automatically read retained request material.
  { key: 'courier.webhooks.raw', label: 'Reveal raw courier webhook bodies and headers', group: 'Administration', adminOnly: false },
  { key: 'pos.settings', label: 'Manage POS printing settings', group: 'Administration', adminOnly: false },
  { key: 'activity.view', label: 'View activity history', group: 'Administration', adminOnly: false },

  // Ecommerce storefront administration
  { key: 'ecommerce.view', label: 'View ecommerce sites and API documentation', group: 'Ecommerce', adminOnly: false },
  { key: 'ecommerce.playground', label: 'Use the site-bound ecommerce API test playground', group: 'Ecommerce', adminOnly: true },
  { key: 'ecommerce.manage', label: 'Create sites and manage storefront configuration', group: 'Ecommerce', adminOnly: true },
  { key: 'ecommerce.keys.manage', label: 'Create and revoke ecommerce API credentials', group: 'Ecommerce', adminOnly: true },
  { key: 'ecommerce.tracking.view', label: 'View ecommerce tracking delivery logs', group: 'Ecommerce', adminOnly: false },
  { key: 'ecommerce.tracking.retry', label: 'Retry ecommerce tracking deliveries', group: 'Ecommerce', adminOnly: true },
  { key: 'ecommerce.analytics.view', label: 'View site-scoped Ecommerce order and visitor analytics', group: 'Ecommerce', adminOnly: false },
  { key: 'ecommerce.attribution.correct', label: 'Correct an Ecommerce order site attribution with an audit reason', group: 'Ecommerce', adminOnly: true },
];

export const ALL_PERMISSION_KEYS = PERMISSIONS.map((p) => p.key);

export const ADMIN_ONLY_PERMISSIONS = new Set<PermissionKey>(
  PERMISSIONS.filter((p) => p.adminOnly).map((p) => p.key),
);

export const PERMISSION_GROUPS = Array.from(new Set(PERMISSIONS.map((p) => p.group)));

const PERMISSION_BY_KEY = new Map(PERMISSIONS.map((permission) => [permission.key, permission]));

/**
 * Turns a stored permission key into the sentence staff read in the UI.
 *
 * Permission keys are an implementation detail: seeing `customer.create` in a
 * profile or a role summary tells a shop assistant nothing, and a mistyped key
 * would look exactly like a real one. Unknown keys are humanised rather than
 * hidden, so a stale permission from an older release is visible instead of
 * silently disappearing.
 */
export function permissionLabel(key: string): string {
  const canonical = key === 'orders.status_override' ? 'orders.status.override' : key;
  const known = PERMISSION_BY_KEY.get(canonical as PermissionKey);
  if (known) return known.label;
  const [group, action] = key.split('.');
  const words = (action ?? group ?? key).replace(/_/g, ' ').replace(/\./g, ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** Group name for an unknown key, so it can still be shown under a heading. */
export function permissionGroup(key: string): string {
  const canonical = key === 'orders.status_override' ? 'orders.status.override' : key;
  return PERMISSION_BY_KEY.get(canonical as PermissionKey)?.group ?? 'Other';
}

export type PermissionSet = ReadonlySet<PermissionKey>;

export function hasPermission(permissions: PermissionSet | string[], key: PermissionKey): boolean {
  const keys = Array.isArray(permissions) ? permissions : [...permissions];
  if (keys.includes(key)) return true;
  // Existing roles may still carry the pre-policy underscore key. Treat it as
  // the canonical grant until the role is edited and saved with the dotted key.
  return key === 'orders.status.override' && keys.includes('orders.status_override');
}

export function hasOrderStatusOverride(permissions: PermissionSet | string[]): boolean {
  return hasPermission(permissions, 'orders.status.override') || hasPermission(permissions, 'orders.status_override');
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
  'transfers.view',
  'reports.view',
];
