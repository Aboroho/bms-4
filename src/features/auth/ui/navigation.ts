import { REPORT_FAMILY_KEYS, type PermissionKey } from '@/lib/permissions';

export type NavItem = {
  label: string;
  href: string;
  icon: string;
  /** A single key, or several when any one of them makes the entry useful. */
  permission: PermissionKey | PermissionKey[];
  exact?: boolean;
  /** Hidden unless the user holds at least one order-creation store assignment. */
  requiresOrderStore?: boolean;
  /**
   * Aggregate-read entry (spec 11): visible when the user holds the permission
   * in *any* assigned store, because the page aggregates those stores — the
   * active store alone does not decide availability.
   */
  aggregateRead?: boolean;
  /**
   * Super-Administrator-only entry (platform integration credentials).
   * Hidden for everyone else regardless of permissions — a Global
   * Administrator must never even see the link. The page and its actions
   * re-enforce the restriction server-side.
   */
  superAdminOnly?: boolean;
};

export type NavGroup = {
  label: string;
  items: NavItem[];
};

/**
 * Navigation structure. Items are hidden when the user lacks the view
 * permission; the server still enforces permissions on every page and action —
 * a hidden entry is never the enforcement.
 */
export const NAV_GROUPS: NavGroup[] = [
  { label: 'Overview', items: [{ label: 'Overview', href: '/overview', icon: 'LayoutDashboard', permission: 'orders.view' }] },
  {
    label: 'Orders',
    items: [
      { label: 'Create Order', href: '/orders/new', icon: 'PlusCircle', permission: 'orders.create', requiresOrderStore: true },
      { label: 'Orders', href: '/orders', icon: 'ShoppingBag', permission: 'orders.view', exact: true },
      { label: 'Returns', href: '/returns', icon: 'RotateCcw', permission: 'returns.view' },
      { label: 'Delivery charges', href: '/order/delivery_charge', icon: 'Truck', permission: 'store.settings.view' },
    ],
  },
  {
    label: 'Catalog',
    items: [
      { label: 'Products', href: '/products', icon: 'Package', permission: 'products.view', exact: true },
      { label: 'Catalogue Settings', href: '/catalogue/setting', icon: 'Tags', permission: ['catalog.categories.manage', 'catalog.brands.manage', 'catalog.attributes.manage'], exact: true },
      { label: 'Price Tags', href: '/price-tags', icon: 'Printer', permission: 'price_tags.print' },
      { label: 'Variant labels', href: '/variant-labels', icon: 'Tags', permission: 'price_tags.print' },
      { label: 'Stock', href: '/stock', icon: 'PackageSearch', permission: 'inventory.stock.view', exact: true, aggregateRead: true },
      { label: 'Inventory', href: '/inventory', icon: 'Boxes', permission: 'inventory.view', exact: true, aggregateRead: true },
      { label: 'Transfers', href: '/transfers', icon: 'ArrowLeftRight', permission: 'transfers.view' },
      { label: 'Adjustments', href: '/inventory/adjustments', icon: 'SlidersHorizontal', permission: 'inventory.view', aggregateRead: true },
    ],
  },
  {
    label: 'Racks',
    items: [
      { label: 'Rack labels', href: '/inventory/rack-labels', icon: 'Printer', permission: 'inventory.racks.view', exact: true },
      { label: 'Rack list', href: '/inventory/racks', icon: 'Boxes', permission: ['inventory.racks.view', 'inventory.racks.manage'], exact: true },
      { label: 'Rack transfer', href: '/inventory/racks/transfer', icon: 'ArrowLeftRight', permission: 'inventory.racks.transfer', exact: true },
      { label: 'Pending rack assign', href: '/inventory/racks/pending', icon: 'Package', permission: ['inventory.racks.view', 'inventory.racks.in', 'inventory.racks.out'], exact: true },
      { label: 'Ready Parcel', href: '/inventory/racks/ready-parcel', icon: 'PackageCheck', permission: 'inventory.ready_parcel.view', exact: true },
    ],
  },
  {
    label: 'Purchasing',
    items: [
      { label: 'Purchases', href: '/purchases', icon: 'Truck', permission: 'purchases.view', exact: true },
      { label: 'Add Purchase', href: '/purchases/new', icon: 'FilePlus2', permission: 'purchases.create' },
    ],
  },
  {
    label: 'People',
    items: [
      { label: 'Customers', href: '/customers', icon: 'Users', permission: 'customers.view' },
      { label: 'Conversations', href: '/communications', icon: 'MessageCircle', permission: 'communications.history.view', aggregateRead: true },
    ],
  },
  {
    label: 'Ecommerce',
    items: [
      // One entry point for Ecommerce site management. Individual sites are
      // opened from this directory through a "Manage site" link that opens the
      // site's own dashboard in a new tab, so there is no second dashboard in
      // this navigation and no per-site navigation inside the BMS shell.
      { label: 'Storefront sites', href: '/ecommerce', icon: 'ShoppingBag', permission: 'ecommerce.view', exact: true },
      { label: 'API documentation', href: '/ecommerce/docs', icon: 'FileText', permission: 'ecommerce.view' },
    ],
  },
  {
    label: 'Finance',
    items: [
      { label: 'Courier Payments', href: '/courier-payment', icon: 'Wallet', permission: 'payments.view' },
      { label: 'Payment Batches', href: '/payment-batches', icon: 'CreditCard', permission: 'payments.batches.view' },
      { label: 'Expenses', href: '/expenses', icon: 'Receipt', permission: 'expenses.view' },
      { label: 'Accounting Batches', href: '/accounting-batches', icon: 'Layers', permission: 'accounting_batches.view' },
    ],
  },
  { label: 'Insight', items: [{ label: 'Reports', href: '/reports', icon: 'BarChart3', permission: [...REPORT_FAMILY_KEYS, 'reports.export'] as PermissionKey[], aggregateRead: true }] },
  {
    label: 'Administration',
    items: [
      { label: 'Users', href: '/admin/users', icon: 'UserCog', permission: 'users.manage' },
      { label: 'Roles', href: '/admin/roles', icon: 'ShieldCheck', permission: 'roles.manage' },
      { label: 'Employees', href: '/admin/employees', icon: 'IdCard', permission: 'employees.manage' },
      { label: 'Store Management', href: '/admin/stores', icon: 'Store', permission: 'stores.manage' },
      { label: 'Courier Settings', href: '/settings/courier', icon: 'Truck', permission: 'courier.settings.view' },
      { label: 'Meta Messaging', href: '/settings/meta', icon: 'MessageCircle', permission: 'meta.settings.view' },
      { label: 'Printing Settings', href: '/settings/printing', icon: 'Printer', permission: 'printing.settings.view' },
      { label: 'General Settings', href: '/settings/general', icon: 'Settings', permission: 'business.settings.view' },
      { label: 'Approvals', href: '/approvals', icon: 'ClipboardCheck', permission: 'approvals.view' },
      { label: 'Integrations', href: '/integrations', icon: 'PlugZap', permission: ['integrations.business.view', 'integrations.store.view'], aggregateRead: true },
      { label: 'Integration Credentials', href: '/admin/integration-credentials', icon: 'KeyRound', permission: 'integrations.business.view', superAdminOnly: true },
      { label: 'Media Library', href: '/media', icon: 'Images', permission: 'media.read' },
      { label: 'Media Settings', href: '/settings/media', icon: 'FolderOpen', permission: 'media.settings.manage' },
      { label: 'Activity', href: '/activity', icon: 'History', permission: 'activity.view' },
    ],
  },
];

/**
 * Builds the visible navigation.
 *
 * `permissions` is the union of the Global Role keys and the active Store Role
 * keys. `aggregateRead` (optional) carries keys the user holds in any assigned
 * store: entries flagged `aggregateRead` become visible from that set too,
 * because those pages aggregate every permitted store.
 */
export function visibleGroups(
  permissions: ReadonlySet<PermissionKey> | string[],
  isAdministrator: boolean,
  /** False when the user holds no order-creation store assignment (spec 4). */
  canCreateOrders = true,
  aggregateRead: ReadonlySet<PermissionKey> | string[] | null = null,
): NavGroup[] {
  const set = permissions instanceof Set ? permissions : new Set(permissions);
  const aggregate = aggregateRead ? (aggregateRead instanceof Set ? aggregateRead : new Set(aggregateRead)) : null;
  const has = (item: NavItem) => {
    if (isAdministrator) return true;
    const keys = Array.isArray(item.permission) ? item.permission : [item.permission];
    if (keys.some((key) => set.has(key))) return true;
    return Boolean(item.aggregateRead && aggregate && keys.some((key) => aggregate.has(key)));
  };
  return NAV_GROUPS.map((group) => ({
    ...group,
    // `isAdministrator` is the caller's Super Administrator flag: ordinary
    // administrators (Global Role) never see superAdminOnly entries.
    items: group.items.filter(
      (item) => (!item.superAdminOnly || isAdministrator) && has(item) && (!item.requiresOrderStore || canCreateOrders),
    ),
  })).filter((group) => group.items.length > 0);
}
