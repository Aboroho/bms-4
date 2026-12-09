export const PERMISSIONS = [
  "products.view", "products.create", "products.edit", "products.archive", "products.restore", "products.delete",
  "costs.view", "catalog_settings.manage",
  "inventory.view", "inventory.adjust", "inventory.override",
  "transfers.view", "transfers.create", "transfers.receive",
  "purchases.view", "purchases.create", "purchases.edit", "purchases.cancel", "purchases.receive", "purchases.receive_over",
  "suppliers.view", "suppliers.manage",
  "customers.view", "customers.create", "customers.edit", "customers.archive", "customers.restore", "customers.delete",
  "orders.view", "orders.create", "orders.edit", "orders.edit_price", "orders.confirm", "orders.hold", "orders.cancel", "orders.courier", "orders.dispatch", "orders.line_status", "orders.status_override", "orders.edit_after_dispatch", "orders.stock_override",
  "returns.manage", "returns.inspect", "exchanges.manage", "exchanges.goods_receipt_override",
  "refunds.record", "refunds.manage", "refunds.override",
  "payments.view", "payments.sync", "payments.create", "payments.match",
  "reports.view", "reports.export", "reports.profit",
  "stores.view", "stores.manage",
  "users.manage", "roles.manage", "employees.manage", "settings.manage", "activity.view",
] as const;

export type PermissionKey = (typeof PERMISSIONS)[number];

export const ADMIN_ONLY_PERMISSIONS: ReadonlySet<PermissionKey> = new Set([
  "inventory.override",
  "purchases.receive_over",
  "orders.status_override",
  "orders.edit_after_dispatch",
  "orders.stock_override",
  "exchanges.goods_receipt_override",
  "refunds.override",
  "stores.manage",
]);

export const PERMISSION_LABELS: Record<PermissionKey, string> = Object.fromEntries(
  PERMISSIONS.map((key) => [key, key.replaceAll(".", " · ")]),
) as Record<PermissionKey, string>;
