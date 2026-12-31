/**
 * Permission catalogue (spec 4) and dependency graph (spec 5).
 *
 * This file is the single source of truth for which permissions exist, whether
 * they are GLOBAL or STORE scoped, how sensitive they are and what they
 * require. The database stores only the neutral metadata (key, label, group,
 * scope, risk) that the role editor renders; dependencies and the security
 * rules around them live here so an administrator cannot edit them at runtime.
 *
 * Scope is never inferred from the key prefix — every entry declares it.
 */

export type PermissionScope = 'GLOBAL' | 'STORE';

export type PermissionRisk = 'STANDARD' | 'ELEVATED' | 'SYSTEM';

/**
 * Where the permission's data lives, used to pick the right data-access mode
 * when a query reads a store-owned record through a globally visible entity.
 */
export type PermissionAccessMode =
  | 'GLOBAL'
  | 'ACTIVE_STORE'
  | 'ASSIGNED_STORES'
  | 'RESOURCE_STORE'
  | 'CROSS_STORE'
  | 'GLOBAL_ENTITY_WITH_STORE_DATA';

/**
 * Where a prerequisite has to hold relative to the permission being checked.
 * `SAME_STORE` means the store the dependent operation targets.
 */
export type DependencyScope =
  | 'GLOBAL'
  | 'SAME_STORE'
  | 'ACTIVE_STORE'
  | 'RESOURCE_STORE'
  | 'ANY_AUTHORIZED_STORE';

export type PermissionRequirement = {
  key: PermissionKey;
  scope: DependencyScope;
};

/**
 * A dependency group. `allOf` needs every prerequisite, `anyOf` needs one.
 * The shape — not an array's length or a function argument — carries the logic.
 */
export type PermissionDependency =
  | { mode: 'allOf'; requires: PermissionRequirement[] }
  | { mode: 'anyOf'; requires: PermissionRequirement[] };

export type PermissionDefinition = {
  key: PermissionKey;
  label: string;
  description: string;
  group: string;
  scope: PermissionScope;
  riskLevel: PermissionRisk;
  dependencies?: PermissionDependency;
  accessMode?: PermissionAccessMode;
};

/** Every key the application knows about. */
export type PermissionKey =
  // ---------------------------------------------------------------- GLOBAL
  // Catalogue and product master
  | 'products.lookup'
  | 'products.view'
  | 'products.create'
  | 'products.content.edit'
  | 'products.pricing.edit'
  | 'products.media.manage'
  | 'products.stock_policy.manage'
  | 'products.archive'
  | 'products.restore'
  | 'products.delete'
  | 'products.export'
  | 'products.import'
  | 'catalog.categories.manage'
  | 'catalog.brands.manage'
  | 'catalog.attributes.manage'
  | 'costs.view'
  | 'costs.edit'
  // Approvals (agent-proposed changes awaiting a human decision)
  | 'approvals.view'
  | 'approvals.approve'
  // Customers
  | 'customers.lookup'
  | 'customers.view'
  | 'customers.create'
  | 'customers.edit'
  | 'customers.archive'
  | 'customers.restore'
  | 'customers.delete'
  // Suppliers
  | 'suppliers.view'
  | 'suppliers.create'
  | 'suppliers.edit'
  | 'suppliers.archive'
  | 'suppliers.delete'
  // Users, roles and employees
  | 'users.view'
  | 'users.manage'
  | 'roles.view'
  | 'roles.manage'
  | 'roles.elevated.manage'
  | 'employees.view'
  | 'employees.manage'
  | 'stores.manage'
  // Global settings and store targeting
  | 'business.settings.view'
  | 'business.settings.manage'
  // Central media library (GLOBAL — a shared business resource)
  | 'media.read'
  | 'media.write'
  | 'media.edit'
  | 'media.rename'
  | 'media.move'
  | 'media.copy'
  | 'media.folder_manage'
  | 'media.metadata.manage'
  | 'media.visibility.manage'
  | 'media.delete'
  | 'media.restore'
  | 'media.permanent_delete'
  | 'media.settings.manage'
  // Integrations — business-scoped connections (GLOBAL)
  | 'integrations.business.view'
  | 'integrations.business.manage'
  | 'integrations.business.use'
  | 'stores.operation.override'
  | 'activity.view'
  // Ecommerce
  | 'ecommerce.view'
  | 'ecommerce.playground'
  | 'ecommerce.manage'
  | 'ecommerce.keys.manage'
  | 'ecommerce.tracking.view'
  | 'ecommerce.tracking.retry'
  | 'ecommerce.analytics.view'
  | 'ecommerce.attribution.correct'
  // ----------------------------------------------------------------- STORE
  // Orders
  | 'orders.view'
  | 'orders.create'
  | 'orders.create.in_store'
  | 'orders.create.facebook'
  | 'orders.create.website'
  | 'orders.create.other'
  | 'orders.edit'
  | 'orders.edit_price'
  | 'orders.labels.manage'
  | 'orders.confirm'
  | 'orders.hold'
  | 'orders.cancel'
  | 'orders.delete'
  | 'orders.mark_dispatched'
  | 'orders.status.override'
  | 'orders.edit_after_dispatch'
  | 'orders.stock_override'
  | 'orders.change_code'
  | 'orders.spreadsheet.manage'
  | 'invoices.print'
  // Returns, exchanges and refunds
  | 'returns.view'
  | 'returns.inspect'
  | 'orders.lines.mark_delivered'
  | 'returns.lines.start_processing'
  | 'returns.lines.mark_returned'
  | 'returns.lines.mark_damaged'
  | 'returns.lines.mark_lost'
  | 'exchanges.view'
  | 'exchanges.create'
  | 'exchanges.cancel'
  | 'exchanges.receive'
  | 'exchanges.goods_receipt_override'
  | 'refunds.record'
  | 'refunds.manage'
  | 'refunds.override'
  // Inventory and transfers
  | 'inventory.stock.view'
  | 'inventory.view'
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
  // Purchases
  | 'purchases.view'
  | 'purchases.create'
  | 'purchases.edit'
  | 'purchases.cancel'
  | 'purchases.receive'
  | 'purchases.complete'
  | 'purchases.extra_received'
  // Courier
  | 'courier.booking.create'
  | 'courier.booking.manual'
  | 'courier.booking.cancel'
  | 'courier.booking.resume'
  | 'courier.status.sync'
  | 'courier.settings.view'
  | 'courier.settings.manage'
  | 'courier.webhooks.view'
  | 'courier.webhooks.raw.view'
  | 'courier.webhooks.retry'
  // Printing
  | 'printing.settings.view'
  | 'printing.settings.manage'
  | 'price_tags.print'
  // Meta messaging and communication history
  | 'meta.settings.view'
  | 'meta.settings.manage'
  | 'communications.history.view'
  | 'communications.identity.manage'
  | 'communications.send'
  // Integrations — store-scoped connections (STORE)
  | 'integrations.store.view'
  | 'integrations.store.manage'
  | 'integrations.store.use'
  // Store settings
  | 'store.settings.view'
  | 'store.settings.manage'
  | 'store.delivery.manage'
  | 'store.payments.manage'
  // Payments and finance
  | 'payments.view'
  | 'payments.record'
  | 'payments.import'
  | 'payments.verify'
  | 'payments.sync'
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
  // Reports
  | 'reports.sales.view'
  | 'reports.dispatch.view'
  | 'reports.returns.view'
  | 'reports.purchases.view'
  | 'reports.inventory.view'
  | 'reports.courier.view'
  | 'reports.payments.view'
  | 'reports.financials.view'
  | 'reports.export'
  | 'reports.profit'
  | 'audit.accounting';

const allOf = (...requires: PermissionRequirement[]): PermissionDependency => ({ mode: 'allOf', requires });
const anyOf = (...requires: PermissionRequirement[]): PermissionDependency => ({ mode: 'anyOf', requires });

/** Prerequisite that must hold in the same store as the dependent permission. */
const same = (key: PermissionKey): PermissionRequirement => ({ key, scope: 'SAME_STORE' });
/** Prerequisite that must hold in the user's global role. */
const global = (key: PermissionKey): PermissionRequirement => ({ key, scope: 'GLOBAL' });
/** Prerequisite that must hold in the store that owns the resource being touched. */
const resource = (key: PermissionKey): PermissionRequirement => ({ key, scope: 'RESOURCE_STORE' });

export const REPORT_FAMILY_KEYS: PermissionKey[] = [
  'reports.sales.view',
  'reports.dispatch.view',
  'reports.returns.view',
  'reports.purchases.view',
  'reports.inventory.view',
  'reports.courier.view',
  'reports.payments.view',
  'reports.financials.view',
];

const reportFamilyRequirements = (): PermissionRequirement[] =>
  REPORT_FAMILY_KEYS.map((key) => ({ key, scope: 'SAME_STORE' as const }));

const ecommerceManagement = (): PermissionDependency => allOf(global('ecommerce.view'));

/**
 * The catalogue. Order matters only for how the role editor groups rows.
 */
export const PERMISSIONS: PermissionDefinition[] = [
  // ============================================================ GLOBAL
  {
    key: 'products.lookup',
    label: 'Look up products',
    description: 'Narrow product and variant lookup inside order and purchase forms. Does not open the catalogue or product detail pages.',
    group: 'Catalogue',
    scope: 'GLOBAL',
    riskLevel: 'STANDARD',
    accessMode: 'GLOBAL',
  },
  { key: 'products.view', label: 'View products', description: 'Browse the catalogue and product detail pages. Does not grant inventory balances.', group: 'Catalogue', scope: 'GLOBAL', riskLevel: 'STANDARD', accessMode: 'GLOBAL' },
  { key: 'products.create', label: 'Create products', description: 'Create products and their variants.', group: 'Catalogue', scope: 'GLOBAL', riskLevel: 'STANDARD', accessMode: 'GLOBAL' },
  { key: 'products.content.edit', label: 'Edit product content', description: 'Edit titles, descriptions, SEO and specifications.', group: 'Catalogue', scope: 'GLOBAL', riskLevel: 'STANDARD', accessMode: 'GLOBAL' },
  { key: 'products.pricing.edit', label: 'Edit product pricing', description: 'Edit selling prices, discounts and price rules.', group: 'Catalogue', scope: 'GLOBAL', riskLevel: 'STANDARD', accessMode: 'GLOBAL' },
  { key: 'products.media.manage', label: 'Manage product media', description: 'Upload, reorder and remove product images.', group: 'Catalogue', scope: 'GLOBAL', riskLevel: 'STANDARD', accessMode: 'GLOBAL' },
  { key: 'products.stock_policy.manage', label: 'Manage stock policy', description: 'Change low-stock thresholds and stock behaviour settings.', group: 'Catalogue', scope: 'GLOBAL', riskLevel: 'STANDARD', accessMode: 'GLOBAL' },
  { key: 'products.archive', label: 'Archive products', description: 'Hide products from the active catalogue.', group: 'Catalogue', scope: 'GLOBAL', riskLevel: 'STANDARD', accessMode: 'GLOBAL' },
  { key: 'products.restore', label: 'Restore archived products', description: 'Bring archived products back into the catalogue.', group: 'Catalogue', scope: 'GLOBAL', riskLevel: 'STANDARD', accessMode: 'GLOBAL' },
  { key: 'products.delete', label: 'Permanently delete products', description: 'Delete products that have no inventory or sales history.', group: 'Catalogue', scope: 'GLOBAL', riskLevel: 'ELEVATED', accessMode: 'GLOBAL' },
  /*
   * Import and export are deliberately separate from `products.create` and from
   * each other. Being able to create one product by hand must not imply the
   * ability to write hundreds from a workbook, and reading the whole catalogue
   * out of the system is a data-egress decision of its own — so neither key
   * implies the other, and neither is implied by any existing catalogue key.
   * Import additionally does NOT grant the right to create shared catalogue
   * definitions (categories, brands, attributes) or to set costs: those stay
   * behind `catalog.*​.manage` and `costs.edit`.
   */
  { key: 'products.export', label: 'Export products', description: 'Download the catalogue, or a selection of it, as a spreadsheet. Cost columns are only included when the holder also has costs.view.', group: 'Catalogue', scope: 'GLOBAL', riskLevel: 'ELEVATED', accessMode: 'GLOBAL' },
  { key: 'products.import', label: 'Import products', description: 'Create products from a product workbook. Does not allow editing existing products, creating shared catalogue definitions, or setting costs.', group: 'Catalogue', scope: 'GLOBAL', riskLevel: 'ELEVATED', accessMode: 'GLOBAL' },
  { key: 'catalog.categories.manage', label: 'Manage categories', description: 'Create, edit and reorder categories.', group: 'Catalogue', scope: 'GLOBAL', riskLevel: 'STANDARD', accessMode: 'GLOBAL' },
  { key: 'catalog.brands.manage', label: 'Manage brands', description: 'Create and edit brands.', group: 'Catalogue', scope: 'GLOBAL', riskLevel: 'STANDARD', accessMode: 'GLOBAL' },
  { key: 'catalog.attributes.manage', label: 'Manage attributes', description: 'Create attributes and their values.', group: 'Catalogue', scope: 'GLOBAL', riskLevel: 'STANDARD', accessMode: 'GLOBAL' },
  { key: 'costs.view', label: 'View costs and valuation', description: 'See variant cost and inventory valuation figures anywhere they appear.', group: 'Catalogue', scope: 'GLOBAL', riskLevel: 'STANDARD', accessMode: 'GLOBAL' },
  { key: 'costs.edit', label: 'Edit current cost', description: 'Set the current cost on a variant. Cost belongs to the variant, not to a store.', group: 'Catalogue', scope: 'GLOBAL', riskLevel: 'STANDARD', accessMode: 'GLOBAL' },
  { key: 'approvals.view', label: 'View approval requests', description: 'See pending and past approval requests (including agent proposals) with their previews. Does not grant the underlying edit permissions.', group: 'Approvals', scope: 'GLOBAL', riskLevel: 'STANDARD', accessMode: 'GLOBAL' },
  {
    key: 'approvals.approve',
    label: 'Decide and execute approvals',
    description: 'Approve or reject approval requests and execute approved items. Execution re-checks the underlying feature permissions at apply time, and the requester can never approve their own request.',
    group: 'Approvals',
    scope: 'GLOBAL',
    riskLevel: 'ELEVATED',
    accessMode: 'GLOBAL',
    dependencies: allOf(global('approvals.view')),
  },

  {
    key: 'customers.lookup',
    label: 'Look up customers',
    description: 'Limited phone/name matching needed to fill an order. Does not open the customer directory.',
    group: 'Customers',
    scope: 'GLOBAL',
    riskLevel: 'STANDARD',
    accessMode: 'GLOBAL',
  },
  { key: 'customers.view', label: 'View customers', description: 'Open the customer directory and customer records.', group: 'Customers', scope: 'GLOBAL', riskLevel: 'STANDARD', accessMode: 'GLOBAL_ENTITY_WITH_STORE_DATA' },
  { key: 'customers.create', label: 'Create customers', description: 'Create customer records.', group: 'Customers', scope: 'GLOBAL', riskLevel: 'STANDARD', accessMode: 'GLOBAL' },
  { key: 'customers.edit', label: 'Edit customers', description: 'Edit customer details and addresses.', group: 'Customers', scope: 'GLOBAL', riskLevel: 'STANDARD', accessMode: 'GLOBAL' },
  { key: 'customers.archive', label: 'Archive customers', description: 'Hide a customer from active lists.', group: 'Customers', scope: 'GLOBAL', riskLevel: 'STANDARD', accessMode: 'GLOBAL' },
  { key: 'customers.restore', label: 'Restore customers', description: 'Bring an archived customer back.', group: 'Customers', scope: 'GLOBAL', riskLevel: 'STANDARD', accessMode: 'GLOBAL' },
  { key: 'customers.delete', label: 'Delete customers', description: 'Delete a customer that has no order history.', group: 'Customers', scope: 'GLOBAL', riskLevel: 'ELEVATED', accessMode: 'GLOBAL' },

  { key: 'suppliers.view', label: 'View suppliers', description: 'Browse the supplier master records.', group: 'Suppliers', scope: 'GLOBAL', riskLevel: 'STANDARD', accessMode: 'GLOBAL_ENTITY_WITH_STORE_DATA' },
  { key: 'suppliers.create', label: 'Create suppliers', description: 'Add a supplier.', group: 'Suppliers', scope: 'GLOBAL', riskLevel: 'STANDARD', accessMode: 'GLOBAL', dependencies: allOf(global('suppliers.view')) },
  { key: 'suppliers.edit', label: 'Edit suppliers', description: 'Edit supplier details.', group: 'Suppliers', scope: 'GLOBAL', riskLevel: 'STANDARD', accessMode: 'GLOBAL', dependencies: allOf(global('suppliers.view')) },
  { key: 'suppliers.archive', label: 'Archive suppliers', description: 'Retire a supplier without deleting history.', group: 'Suppliers', scope: 'GLOBAL', riskLevel: 'STANDARD', accessMode: 'GLOBAL', dependencies: allOf(global('suppliers.view')) },
  { key: 'suppliers.delete', label: 'Delete suppliers', description: 'Delete a supplier with no purchases.', group: 'Suppliers', scope: 'GLOBAL', riskLevel: 'ELEVATED', accessMode: 'GLOBAL', dependencies: allOf(global('suppliers.view')) },

  { key: 'users.view', label: 'View users', description: 'Browse user accounts.', group: 'Administration', scope: 'GLOBAL', riskLevel: 'STANDARD', accessMode: 'GLOBAL' },
  { key: 'users.manage', label: 'Manage users', description: 'Create, edit, activate and deactivate user accounts and reset passwords. Never grants Super Administrator status.', group: 'Administration', scope: 'GLOBAL', riskLevel: 'STANDARD', accessMode: 'GLOBAL' },
  { key: 'roles.view', label: 'View roles', description: 'Browse Global and Store roles and their permissions.', group: 'Administration', scope: 'GLOBAL', riskLevel: 'STANDARD', accessMode: 'GLOBAL' },
  { key: 'roles.manage', label: 'Manage roles', description: 'Create and edit ordinary Global and Store roles. Cannot grant elevated permissions.', group: 'Administration', scope: 'GLOBAL', riskLevel: 'STANDARD', accessMode: 'GLOBAL' },
  {
    key: 'roles.elevated.manage',
    label: 'Manage elevated permissions',
    description: 'Grant or remove permissions marked ELEVATED. Only a Super Administrator may hold this.',
    group: 'Administration',
    scope: 'GLOBAL',
    riskLevel: 'SYSTEM',
    accessMode: 'GLOBAL',
  },
  { key: 'employees.view', label: 'View employees', description: 'Browse the employee directory.', group: 'Administration', scope: 'GLOBAL', riskLevel: 'STANDARD', accessMode: 'GLOBAL' },
  { key: 'employees.manage', label: 'Manage employees', description: 'Create and edit employee records.', group: 'Administration', scope: 'GLOBAL', riskLevel: 'STANDARD', accessMode: 'GLOBAL' },
  { key: 'stores.manage', label: 'Manage stores', description: 'Create, rename, activate and deactivate physical stores.', group: 'Administration', scope: 'GLOBAL', riskLevel: 'ELEVATED', accessMode: 'GLOBAL' },

  { key: 'business.settings.view', label: 'View business settings', description: 'Read genuinely business-wide settings.', group: 'Administration', scope: 'GLOBAL', riskLevel: 'STANDARD', accessMode: 'GLOBAL' },
  { key: 'business.settings.manage', label: 'Manage business settings', description: 'Change business-wide settings such as company details and numbering.', group: 'Administration', scope: 'GLOBAL', riskLevel: 'STANDARD', accessMode: 'GLOBAL' },
  {
    key: 'stores.operation.override',
    label: 'Override target store for one operation',
    description: 'Pick a different target store for a single operation without changing the globally selected store. Still requires the capability in that store and never reaches an unassigned store.',
    group: 'Administration',
    scope: 'GLOBAL',
    riskLevel: 'ELEVATED',
    accessMode: 'GLOBAL',
  },
  /*
   * Central media library. Capabilities are deliberately granular: selecting
   * an existing file (read) must not imply uploading (write), reorganizing
   * (edit), trashing (delete) or permanently destroying files. Every other
   * capability requires media.read. None of these keys is granted
   * automatically with product or other entity permissions — an administrator
   * grants them per role, and entity editing keeps its own permission.
   */
  { key: 'media.read', label: 'Browse media library', description: 'Browse, search, preview and select existing files in the central media library.', group: 'Media', scope: 'GLOBAL', riskLevel: 'STANDARD', accessMode: 'GLOBAL' },
  { key: 'media.write', label: 'Upload media', description: 'Upload files and create folders in the media library.', group: 'Media', scope: 'GLOBAL', riskLevel: 'STANDARD', accessMode: 'GLOBAL', dependencies: allOf(global('media.read')) },
  { key: 'media.edit', label: 'Organize media', description: 'Organize the library: rename, move and copy files and folders, edit metadata and change visibility.', group: 'Media', scope: 'GLOBAL', riskLevel: 'STANDARD', accessMode: 'GLOBAL', dependencies: allOf(global('media.read'), global('media.rename'), global('media.move'), global('media.copy'), global('media.folder_manage'), global('media.metadata.manage'), global('media.visibility.manage')) },
  // Granular organize grants used by the MCP agent actor (see
  // BMS_AGENT_MEDIA_PERMISSIONS): the umbrella media.edit stays the UI
  // grant, while the agent receives only the slices it is configured for.
  { key: 'media.rename', label: 'Rename media files', description: 'Rename existing files in the media library.', group: 'Media', scope: 'GLOBAL', riskLevel: 'STANDARD', accessMode: 'GLOBAL', dependencies: allOf(global('media.read')) },
  { key: 'media.move', label: 'Move media files', description: 'Move existing files between media-library folders (including root).', group: 'Media', scope: 'GLOBAL', riskLevel: 'STANDARD', accessMode: 'GLOBAL', dependencies: allOf(global('media.read')) },
  { key: 'media.copy', label: 'Copy media files', description: 'Copy existing files and folders within the media library.', group: 'Media', scope: 'GLOBAL', riskLevel: 'STANDARD', accessMode: 'GLOBAL', dependencies: allOf(global('media.read')) },
  { key: 'media.folder_manage', label: 'Manage media folders', description: 'Create and rename folders in the media library.', group: 'Media', scope: 'GLOBAL', riskLevel: 'STANDARD', accessMode: 'GLOBAL', dependencies: allOf(global('media.read')) },
  { key: 'media.metadata.manage', label: 'Edit media metadata', description: 'Edit file metadata such as default alt text.', group: 'Media', scope: 'GLOBAL', riskLevel: 'STANDARD', accessMode: 'GLOBAL', dependencies: allOf(global('media.read')) },
  { key: 'media.visibility.manage', label: 'Change media visibility', description: 'Switch files between private and public visibility.', group: 'Media', scope: 'GLOBAL', riskLevel: 'ELEVATED', accessMode: 'GLOBAL', dependencies: allOf(global('media.read')) },
  { key: 'media.delete', label: 'Move media to recycle bin', description: 'Move unreferenced files and folders into the recycle bin (soft delete).', group: 'Media', scope: 'GLOBAL', riskLevel: 'ELEVATED', accessMode: 'GLOBAL', dependencies: allOf(global('media.read')) },
  { key: 'media.restore', label: 'Restore media', description: 'Restore files and folders from the recycle bin.', group: 'Media', scope: 'GLOBAL', riskLevel: 'STANDARD', accessMode: 'GLOBAL', dependencies: allOf(global('media.read')) },
  { key: 'media.permanent_delete', label: 'Permanently delete media', description: 'Permanently delete trashed files and empty the recycle bin. Referenced files can never be permanently deleted.', group: 'Media', scope: 'GLOBAL', riskLevel: 'ELEVATED', accessMode: 'GLOBAL', dependencies: allOf(global('media.read')) },
  { key: 'media.settings.manage', label: 'Manage media settings', description: 'Configure the storage backend, upload restrictions and recycle-bin policy. Storage credentials come from the environment and are never stored here.', group: 'Media', scope: 'GLOBAL', riskLevel: 'ELEVATED', accessMode: 'GLOBAL', dependencies: allOf(global('media.read')) },
  { key: 'integrations.business.view', label: 'View business integrations', description: 'See business-scoped connected accounts (available to every store) on the Integrations page.', group: 'Integrations', scope: 'GLOBAL', riskLevel: 'STANDARD', accessMode: 'GLOBAL' },
  { key: 'integrations.business.manage', label: 'Manage business integrations', description: 'Connect, reauthorize, test and disconnect business-scoped external accounts.', group: 'Integrations', scope: 'GLOBAL', riskLevel: 'ELEVATED', accessMode: 'GLOBAL', dependencies: allOf(global('integrations.business.view')) },
  { key: 'integrations.business.use', label: 'Use business integrations', description: 'Permit features to operate through business-scoped connected accounts. Checked per consuming feature alongside its own permissions.', group: 'Integrations', scope: 'GLOBAL', riskLevel: 'STANDARD', accessMode: 'GLOBAL', dependencies: allOf(global('integrations.business.view')) },

  { key: 'activity.view', label: 'View activity history', description: 'Open the activity screen. Store-owned rows are still filtered by store authorization.', group: 'Administration', scope: 'GLOBAL', riskLevel: 'STANDARD', accessMode: 'GLOBAL_ENTITY_WITH_STORE_DATA' },

  { key: 'ecommerce.view', label: 'View ecommerce sites', description: 'Browse ecommerce sites and the API documentation.', group: 'Ecommerce', scope: 'GLOBAL', riskLevel: 'STANDARD', accessMode: 'GLOBAL' },
  { key: 'ecommerce.playground', label: 'Use the API playground', description: 'Run site-bound ecommerce API test requests.', group: 'Ecommerce', scope: 'GLOBAL', riskLevel: 'ELEVATED', accessMode: 'GLOBAL', dependencies: ecommerceManagement() },
  { key: 'ecommerce.manage', label: 'Manage storefronts', description: 'Create sites and change storefront configuration.', group: 'Ecommerce', scope: 'GLOBAL', riskLevel: 'ELEVATED', accessMode: 'GLOBAL', dependencies: ecommerceManagement() },
  { key: 'ecommerce.keys.manage', label: 'Manage API credentials', description: 'Create and revoke ecommerce API credentials.', group: 'Ecommerce', scope: 'GLOBAL', riskLevel: 'ELEVATED', accessMode: 'GLOBAL', dependencies: ecommerceManagement() },
  { key: 'ecommerce.tracking.view', label: 'View tracking logs', description: 'Read ecommerce tracking delivery logs.', group: 'Ecommerce', scope: 'GLOBAL', riskLevel: 'STANDARD', accessMode: 'GLOBAL', dependencies: ecommerceManagement() },
  { key: 'ecommerce.tracking.retry', label: 'Retry tracking deliveries', description: 'Re-queue failed ecommerce tracking deliveries.', group: 'Ecommerce', scope: 'GLOBAL', riskLevel: 'ELEVATED', accessMode: 'GLOBAL', dependencies: ecommerceManagement() },
  { key: 'ecommerce.analytics.view', label: 'View ecommerce analytics', description: 'Read site-scoped ecommerce order and visitor analytics.', group: 'Ecommerce', scope: 'GLOBAL', riskLevel: 'STANDARD', accessMode: 'GLOBAL', dependencies: ecommerceManagement() },
  { key: 'ecommerce.attribution.correct', label: 'Correct site attribution', description: 'Re-attribute an ecommerce order to another site with an audit reason.', group: 'Ecommerce', scope: 'GLOBAL', riskLevel: 'ELEVATED', accessMode: 'GLOBAL', dependencies: ecommerceManagement() },

  // ============================================================= STORE
  { key: 'orders.view', label: 'View orders', description: 'Read orders in the store.', group: 'Orders', scope: 'STORE', riskLevel: 'STANDARD', accessMode: 'ACTIVE_STORE' },
  {
    key: 'orders.create',
    label: 'Create orders',
    description: 'Create customer orders. Requires product lookup, customer lookup and stock visibility in the same store.',
    group: 'Orders',
    scope: 'STORE',
    riskLevel: 'STANDARD',
    accessMode: 'ACTIVE_STORE',
    dependencies: allOf(global('products.lookup'), global('customers.lookup'), same('inventory.stock.view')),
  },
  { key: 'orders.create.in_store', label: 'Create in-store orders', description: 'Create counter sales handed to the customer at the store. Requires Create orders in the same store.', group: 'Orders', scope: 'STORE', riskLevel: 'STANDARD', accessMode: 'ACTIVE_STORE', dependencies: allOf(same('orders.create')) },
  { key: 'orders.create.facebook', label: 'Create Facebook orders', description: 'Create orders taken through Facebook. Requires Create orders in the same store.', group: 'Orders', scope: 'STORE', riskLevel: 'STANDARD', accessMode: 'ACTIVE_STORE', dependencies: allOf(same('orders.create')) },
  { key: 'orders.create.website', label: 'Create website orders', description: 'Manually create Website-channel orders from the dashboard. Orders arriving through an authenticated Ecommerce site do not need this permission. Requires Create orders in the same store.', group: 'Orders', scope: 'STORE', riskLevel: 'STANDARD', accessMode: 'ACTIVE_STORE', dependencies: allOf(same('orders.create')) },
  { key: 'orders.create.other', label: 'Create other-channel orders', description: 'Create orders taken through any other channel. Requires Create orders in the same store.', group: 'Orders', scope: 'STORE', riskLevel: 'STANDARD', accessMode: 'ACTIVE_STORE', dependencies: allOf(same('orders.create')) },
  { key: 'orders.edit', label: 'Edit orders', description: 'Edit order lines, customer and delivery details before dispatch.', group: 'Orders', scope: 'STORE', riskLevel: 'STANDARD', accessMode: 'RESOURCE_STORE', dependencies: allOf(same('orders.view')) },
  { key: 'orders.edit_price', label: 'Override prices', description: 'Change line or order prices.', group: 'Orders', scope: 'STORE', riskLevel: 'STANDARD', accessMode: 'RESOURCE_STORE', dependencies: anyOf(same('orders.create'), same('orders.edit')) },
  { key: 'orders.labels.manage', label: 'Manage order labels', description: 'Add and remove manual order labels.', group: 'Orders', scope: 'STORE', riskLevel: 'STANDARD', accessMode: 'RESOURCE_STORE', dependencies: allOf(same('orders.view')) },
  { key: 'orders.confirm', label: 'Confirm orders', description: 'Move orders to Confirmed, rechecking stock.', group: 'Orders', scope: 'STORE', riskLevel: 'STANDARD', accessMode: 'RESOURCE_STORE', dependencies: allOf(same('orders.view')) },
  { key: 'orders.hold', label: 'Hold orders', description: 'Put orders On hold.', group: 'Orders', scope: 'STORE', riskLevel: 'STANDARD', accessMode: 'RESOURCE_STORE', dependencies: allOf(same('orders.view')) },
  { key: 'orders.cancel', label: 'Cancel orders', description: 'Cancel pre-dispatch orders.', group: 'Orders', scope: 'STORE', riskLevel: 'STANDARD', accessMode: 'RESOURCE_STORE', dependencies: allOf(same('orders.view')) },
  { key: 'orders.delete', label: 'Delete cancelled orders', description: 'Permanently delete an eligible cancelled order.', group: 'Orders', scope: 'STORE', riskLevel: 'ELEVATED', accessMode: 'RESOURCE_STORE', dependencies: allOf(same('orders.view')) },
  { key: 'orders.mark_dispatched', label: 'Mark dispatched', description: 'Record the physical courier handover.', group: 'Orders', scope: 'STORE', riskLevel: 'STANDARD', accessMode: 'RESOURCE_STORE', dependencies: allOf(same('orders.view')) },
  { key: 'orders.status.override', label: 'Override order status', description: 'Force an order header status outside the normal transitions, with a reason.', group: 'Orders', scope: 'STORE', riskLevel: 'ELEVATED', accessMode: 'RESOURCE_STORE', dependencies: allOf(same('orders.view')) },
  { key: 'orders.edit_after_dispatch', label: 'Edit after dispatch', description: 'Edit an order after it has been dispatched.', group: 'Orders', scope: 'STORE', riskLevel: 'ELEVATED', accessMode: 'RESOURCE_STORE', dependencies: allOf(same('orders.view'), same('orders.edit')) },
  { key: 'orders.stock_override', label: 'Confirm despite shortage', description: 'Confirm an order that is short of available stock.', group: 'Orders', scope: 'STORE', riskLevel: 'ELEVATED', accessMode: 'RESOURCE_STORE', dependencies: allOf(same('orders.view'), same('orders.confirm')) },
  { key: 'orders.change_code', label: 'Change order code', description: 'Rename an order code before dispatch. The previous code stays on courier booking attempts and in the audit history.', group: 'Orders', scope: 'STORE', riskLevel: 'ELEVATED', accessMode: 'RESOURCE_STORE', dependencies: allOf(same('orders.view')) },
  { key: 'orders.spreadsheet.manage', label: 'Manage order spreadsheet sync', description: 'Configure Google Sheets destinations for this store\u2019s orders and choose which order fields are written to which spreadsheet columns. Does not by itself grant use of any Google connection \u2014 integration use permissions are checked separately.', group: 'Orders', scope: 'STORE', riskLevel: 'ELEVATED', accessMode: 'RESOURCE_STORE', dependencies: allOf(same('orders.view')) },
  { key: 'invoices.print', label: 'Print invoices', description: 'Print order invoices and courier labels for an order.', group: 'Orders', scope: 'STORE', riskLevel: 'STANDARD', accessMode: 'RESOURCE_STORE', dependencies: allOf(same('orders.view')) },

  { key: 'returns.view', label: 'View returns', description: 'Open the Return & delivery workspace. Does not authorize any return operation by itself.', group: 'Returns', scope: 'STORE', riskLevel: 'STANDARD', accessMode: 'ACTIVE_STORE' },
  { key: 'returns.inspect', label: 'Inspect returns', description: 'Inspect physically returned goods.', group: 'Returns', scope: 'STORE', riskLevel: 'STANDARD', accessMode: 'RESOURCE_STORE', dependencies: allOf(same('returns.view')) },

  // Line-item statuses. Each is its own capability: a clerk allowed to mark a
  // quantity Delivered never gains the right to receive a return or write stock
  // off as Damaged or Lost.
  { key: 'orders.lines.mark_delivered', label: 'Mark line quantities delivered', description: 'Mark dispatched line quantities Delivered. Only affects line quantities — it is not order cancellation, confirmation or hold.', group: 'Line outcomes', scope: 'STORE', riskLevel: 'STANDARD', accessMode: 'RESOURCE_STORE', dependencies: allOf(same('orders.view')) },
  { key: 'returns.lines.start_processing', label: 'Start return processing on line quantities', description: 'Move line quantities into Return processing.', group: 'Line outcomes', scope: 'STORE', riskLevel: 'STANDARD', accessMode: 'RESOURCE_STORE', dependencies: allOf(same('orders.view')) },
  { key: 'returns.lines.mark_returned', label: 'Mark quantities returned', description: 'Mark physically received quantities Returned, putting them back into available stock.', group: 'Line outcomes', scope: 'STORE', riskLevel: 'STANDARD', accessMode: 'RESOURCE_STORE', dependencies: allOf(same('orders.view')) },
  { key: 'returns.lines.mark_damaged', label: 'Mark quantities damaged', description: 'Mark received quantities Damaged, moving them into damaged inventory.', group: 'Line outcomes', scope: 'STORE', riskLevel: 'STANDARD', accessMode: 'RESOURCE_STORE', dependencies: allOf(same('orders.view')) },
  { key: 'returns.lines.mark_lost', label: 'Mark quantities lost', description: 'Write quantities off as Lost.', group: 'Line outcomes', scope: 'STORE', riskLevel: 'STANDARD', accessMode: 'RESOURCE_STORE', dependencies: allOf(same('orders.view')) },

  // Exchanges. Four independent capabilities: seeing exchange history and
  // pending receipts, starting an exchange, cancelling one, and confirming the
  // physical receipt of the original goods.
  { key: 'exchanges.view', label: 'View exchanges', description: 'View exchange history, exchange relationships and pending exchange goods receipts.', group: 'Exchanges', scope: 'STORE', riskLevel: 'STANDARD', accessMode: 'RESOURCE_STORE', dependencies: allOf(resource('orders.view')) },
  { key: 'exchanges.create', label: 'Create exchanges', description: 'Create an exchange and initiate its linked replacement order. Does not grant exchange cancellation or goods receipt.', group: 'Exchanges', scope: 'STORE', riskLevel: 'STANDARD', accessMode: 'RESOURCE_STORE', dependencies: allOf(resource('exchanges.view'), same('orders.create')) },
  { key: 'exchanges.cancel', label: 'Cancel exchanges', description: 'Cancel an exchange and restore eligible original quantities.', group: 'Exchanges', scope: 'STORE', riskLevel: 'STANDARD', accessMode: 'RESOURCE_STORE', dependencies: allOf(resource('exchanges.view'), resource('orders.cancel')) },
  { key: 'exchanges.receive', label: 'Receive exchange goods', description: 'Confirm physical receipt of the original exchanged goods.', group: 'Exchanges', scope: 'STORE', riskLevel: 'STANDARD', accessMode: 'RESOURCE_STORE', dependencies: allOf(resource('exchanges.view')) },
  { key: 'exchanges.goods_receipt_override', label: 'Reverse goods receipt', description: 'Reverse an exchanged-goods receipt.', group: 'Exchanges', scope: 'STORE', riskLevel: 'ELEVATED', accessMode: 'RESOURCE_STORE', dependencies: allOf(resource('exchanges.receive')) },
  { key: 'refunds.record', label: 'Record refunds', description: 'Record refunds against collected money.', group: 'Returns', scope: 'STORE', riskLevel: 'STANDARD', accessMode: 'RESOURCE_STORE', dependencies: allOf(same('orders.view')) },
  { key: 'refunds.manage', label: 'Manage refunds', description: 'Edit and delete recorded refunds.', group: 'Returns', scope: 'STORE', riskLevel: 'STANDARD', accessMode: 'RESOURCE_STORE', dependencies: allOf(same('orders.view')) },
  { key: 'refunds.override', label: 'Refund above collected', description: 'Refund more than the order has collected.', group: 'Returns', scope: 'STORE', riskLevel: 'ELEVATED', accessMode: 'RESOURCE_STORE', dependencies: allOf(same('refunds.record')) },

  { key: 'inventory.stock.view', label: 'View Stock page', description: 'Read-only stock visibility. Unlocks the Stock page and the order picker visible-scope figures.', group: 'Inventory', scope: 'STORE', riskLevel: 'STANDARD', accessMode: 'ASSIGNED_STORES' },
  { key: 'inventory.view', label: 'View inventory', description: 'Read inventory balances, the Inventory page and adjustment workspace.', group: 'Inventory', scope: 'STORE', riskLevel: 'STANDARD', accessMode: 'ASSIGNED_STORES' },
  { key: 'inventory.racks.view', label: 'View racks', description: 'Read rack stock and pending rack work.', group: 'Inventory', scope: 'STORE', riskLevel: 'STANDARD', accessMode: 'ACTIVE_STORE' },
  { key: 'inventory.racks.manage', label: 'Manage racks', description: 'Create, renumber and delete racks.', group: 'Inventory', scope: 'STORE', riskLevel: 'STANDARD', accessMode: 'ACTIVE_STORE', dependencies: allOf(same('inventory.racks.view')) },
  { key: 'inventory.racks.in', label: 'Rack stock in', description: 'Move sellable stock into racks.', group: 'Inventory', scope: 'STORE', riskLevel: 'STANDARD', accessMode: 'ACTIVE_STORE' },
  { key: 'inventory.racks.out', label: 'Rack stock out', description: 'Remove stock from racks.', group: 'Inventory', scope: 'STORE', riskLevel: 'STANDARD', accessMode: 'ACTIVE_STORE' },
  { key: 'inventory.racks.transfer', label: 'Move stock between racks', description: 'Transfer stock from one rack to another.', group: 'Inventory', scope: 'STORE', riskLevel: 'STANDARD', accessMode: 'ACTIVE_STORE' },
  { key: 'inventory.adjust', label: 'Create adjustments', description: 'Create and post inventory adjustments.', group: 'Inventory', scope: 'STORE', riskLevel: 'STANDARD', accessMode: 'ACTIVE_STORE', dependencies: allOf(same('inventory.view')) },
  { key: 'inventory.adjust.approve', label: 'Approve adjustments', description: 'Approve posted inventory adjustments.', group: 'Inventory', scope: 'STORE', riskLevel: 'STANDARD', accessMode: 'ACTIVE_STORE', dependencies: allOf(same('inventory.view')) },
  { key: 'inventory.adjust.reverse', label: 'Reverse adjustments', description: 'Reverse posted inventory adjustments.', group: 'Inventory', scope: 'STORE', riskLevel: 'STANDARD', accessMode: 'ACTIVE_STORE', dependencies: allOf(same('inventory.view')) },
  { key: 'inventory.override', label: 'Override negative stock', description: 'Post a movement that would take a bucket negative.', group: 'Inventory', scope: 'STORE', riskLevel: 'ELEVATED', accessMode: 'ACTIVE_STORE', dependencies: allOf(same('inventory.adjust')) },
  { key: 'inventory.movements.view', label: 'View movements', description: 'Read the inventory movement ledger.', group: 'Inventory', scope: 'STORE', riskLevel: 'STANDARD', accessMode: 'ASSIGNED_STORES', dependencies: allOf(same('inventory.view')) },
  { key: 'inventory.cost.view', label: 'View inventory cost', description: 'See cost on inventory and valuation views.', group: 'Inventory', scope: 'STORE', riskLevel: 'STANDARD', accessMode: 'ASSIGNED_STORES', dependencies: allOf(same('inventory.view'), global('costs.view')) },
  { key: 'inventory.reconcile', label: 'Reconcile inventory', description: 'Run inventory reconciliation.', group: 'Inventory', scope: 'STORE', riskLevel: 'STANDARD', accessMode: 'ACTIVE_STORE', dependencies: allOf(same('inventory.view'), same('inventory.movements.view')) },
  { key: 'inventory.ready_parcel.view', label: 'View Ready Parcel', description: 'Read Ready Parcel batches and their order details.', group: 'Inventory', scope: 'STORE', riskLevel: 'STANDARD', accessMode: 'ACTIVE_STORE' },
  { key: 'inventory.ready_parcel.start', label: 'Start Ready Parcel', description: 'Start a Ready Parcel batch.', group: 'Inventory', scope: 'STORE', riskLevel: 'STANDARD', accessMode: 'ACTIVE_STORE', dependencies: allOf(same('inventory.ready_parcel.view')) },
  { key: 'inventory.ready_parcel.update', label: 'Update Ready Parcel', description: 'Update, pause, resume and skip Ready Parcel work.', group: 'Inventory', scope: 'STORE', riskLevel: 'STANDARD', accessMode: 'ACTIVE_STORE', dependencies: allOf(same('inventory.ready_parcel.view')) },
  { key: 'inventory.ready_parcel.confirm', label: 'Confirm Ready Parcel', description: 'Confirm a Ready Parcel batch and rack out its units.', group: 'Inventory', scope: 'STORE', riskLevel: 'STANDARD', accessMode: 'ACTIVE_STORE', dependencies: allOf(same('inventory.ready_parcel.view'), same('inventory.racks.out')) },
  { key: 'inventory.ready_parcel.discard', label: 'Discard Ready Parcel', description: 'Discard an unfinished Ready Parcel batch.', group: 'Inventory', scope: 'STORE', riskLevel: 'STANDARD', accessMode: 'ACTIVE_STORE', dependencies: allOf(same('inventory.ready_parcel.view')) },
  { key: 'transfers.view', label: 'View transfers', description: 'Read stock transfers.', group: 'Inventory', scope: 'STORE', riskLevel: 'STANDARD', accessMode: 'ASSIGNED_STORES' },
  { key: 'transfers.create', label: 'Create transfers', description: 'Create and post transfers. Requires the permission in both stores.', group: 'Inventory', scope: 'STORE', riskLevel: 'STANDARD', accessMode: 'CROSS_STORE' },
  { key: 'transfers.reverse', label: 'Reverse transfers', description: 'Reverse a posted transfer. Requires the permission in both original stores.', group: 'Inventory', scope: 'STORE', riskLevel: 'ELEVATED', accessMode: 'CROSS_STORE', dependencies: allOf(same('transfers.view')) },

  { key: 'purchases.view', label: 'View purchases', description: 'Read purchase orders in the store.', group: 'Purchasing', scope: 'STORE', riskLevel: 'STANDARD', accessMode: 'ACTIVE_STORE' },
  { key: 'purchases.create', label: 'Create purchases', description: 'Create purchase orders. Requires global product lookup.', group: 'Purchasing', scope: 'STORE', riskLevel: 'STANDARD', accessMode: 'ACTIVE_STORE', dependencies: allOf(global('products.lookup')) },
  { key: 'purchases.edit', label: 'Edit purchases', description: 'Edit open purchase orders.', group: 'Purchasing', scope: 'STORE', riskLevel: 'STANDARD', accessMode: 'ACTIVE_STORE', dependencies: allOf(same('purchases.view')) },
  { key: 'purchases.cancel', label: 'Cancel purchases', description: 'Cancel purchase orders.', group: 'Purchasing', scope: 'STORE', riskLevel: 'STANDARD', accessMode: 'ACTIVE_STORE', dependencies: allOf(same('purchases.view')) },
  { key: 'purchases.receive', label: 'Receive purchases', description: 'Record purchase receipts.', group: 'Purchasing', scope: 'STORE', riskLevel: 'STANDARD', accessMode: 'ACTIVE_STORE', dependencies: allOf(same('purchases.view')) },
  { key: 'purchases.complete', label: 'Complete purchases', description: 'Complete purchases and record lost quantities.', group: 'Purchasing', scope: 'STORE', riskLevel: 'STANDARD', accessMode: 'ACTIVE_STORE', dependencies: allOf(same('purchases.view')) },
  { key: 'purchases.extra_received', label: 'Record extra received', description: 'Record quantities received beyond the ordered amount.', group: 'Purchasing', scope: 'STORE', riskLevel: 'STANDARD', accessMode: 'ACTIVE_STORE', dependencies: allOf(same('purchases.view')) },

  { key: 'courier.booking.create', label: 'Book courier parcels', description: 'Book parcels with the configured courier.', group: 'Courier', scope: 'STORE', riskLevel: 'STANDARD', accessMode: 'RESOURCE_STORE', dependencies: allOf(same('orders.view')) },
  { key: 'courier.booking.manual', label: 'Manual courier booking', description: 'Record a booking made outside the system.', group: 'Courier', scope: 'STORE', riskLevel: 'STANDARD', accessMode: 'RESOURCE_STORE', dependencies: allOf(same('orders.view')) },
  { key: 'courier.booking.cancel', label: 'Cancel courier bookings', description: 'Cancel a courier booking.', group: 'Courier', scope: 'STORE', riskLevel: 'STANDARD', accessMode: 'RESOURCE_STORE', dependencies: allOf(same('orders.view')) },
  { key: 'courier.booking.resume', label: 'Resume courier bookings', description: 'Resume a previously cancelled booking.', group: 'Courier', scope: 'STORE', riskLevel: 'STANDARD', accessMode: 'RESOURCE_STORE', dependencies: allOf(same('orders.view')) },
  { key: 'courier.status.sync', label: 'Sync courier status', description: 'Pull the latest status from the provider.', group: 'Courier', scope: 'STORE', riskLevel: 'STANDARD', accessMode: 'RESOURCE_STORE', dependencies: allOf(same('orders.view')) },
  { key: 'courier.settings.view', label: 'View courier settings', description: 'Read courier accounts and provider configuration.', group: 'Courier', scope: 'STORE', riskLevel: 'STANDARD', accessMode: 'ACTIVE_STORE' },
  { key: 'courier.settings.manage', label: 'Manage courier settings', description: 'Create and edit courier accounts and credentials for the store.', group: 'Courier', scope: 'STORE', riskLevel: 'ELEVATED', accessMode: 'ACTIVE_STORE', dependencies: allOf(same('courier.settings.view')) },
  { key: 'courier.webhooks.view', label: 'View courier webhooks', description: 'Read processed courier webhook history.', group: 'Courier', scope: 'STORE', riskLevel: 'STANDARD', accessMode: 'ACTIVE_STORE' },
  { key: 'courier.webhooks.raw.view', label: 'Reveal raw webhooks', description: 'Read retained raw webhook bodies, headers and provider payloads.', group: 'Courier', scope: 'STORE', riskLevel: 'ELEVATED', accessMode: 'ACTIVE_STORE', dependencies: allOf(same('courier.webhooks.view')) },
  { key: 'courier.webhooks.retry', label: 'Retry courier webhooks', description: 'Re-process a stored courier webhook.', group: 'Courier', scope: 'STORE', riskLevel: 'ELEVATED', accessMode: 'ACTIVE_STORE', dependencies: allOf(same('courier.webhooks.view')) },

  { key: 'printing.settings.view', label: 'View printing settings', description: "Read the store's document configuration.", group: 'Printing', scope: 'STORE', riskLevel: 'STANDARD', accessMode: 'ACTIVE_STORE' },

  // Communications (Meta messaging and communication history)
  { key: 'meta.settings.view', label: 'View Meta messaging settings', description: "Read the store's connected Facebook Pages and Instagram accounts and the Meta webhook setup guidance.", group: 'Communications', scope: 'STORE', riskLevel: 'STANDARD', accessMode: 'ACTIVE_STORE' },
  { key: 'meta.settings.manage', label: 'Manage Meta messaging settings', description: 'Connect and disconnect Meta accounts, update credentials and manage account settings for the store.', group: 'Communications', scope: 'STORE', riskLevel: 'ELEVATED', accessMode: 'ACTIVE_STORE', dependencies: allOf(same('meta.settings.view')) },
  { key: 'communications.history.view', label: 'View communication history', description: 'Read captured Messenger/Instagram/WhatsApp conversation history and use the conversations inbox, for the stores this permission is granted in.', group: 'Communications', scope: 'STORE', riskLevel: 'STANDARD', accessMode: 'ASSIGNED_STORES' },
  { key: 'communications.identity.manage', label: 'Link communication identities', description: 'Link or unlink Messenger/Instagram/WhatsApp identities to customer records, in the stores this permission is granted in.', group: 'Communications', scope: 'STORE', riskLevel: 'ELEVATED', accessMode: 'RESOURCE_STORE', dependencies: allOf(same('communications.history.view')) },
  { key: 'communications.send', label: 'Send conversation messages', description: 'Reply to customers from the in-app conversation chat through the connected Messenger, Instagram and WhatsApp accounts of the stores this permission is granted in. Checked separately from viewing history.', group: 'Communications', scope: 'STORE', riskLevel: 'STANDARD', accessMode: 'RESOURCE_STORE', dependencies: allOf(same('communications.history.view')) },
  { key: 'integrations.store.view', label: 'View store integrations', description: "See this store's connected external accounts on the Integrations page.", group: 'Integrations', scope: 'STORE', riskLevel: 'STANDARD', accessMode: 'ASSIGNED_STORES' },
  { key: 'integrations.store.manage', label: 'Manage store integrations', description: 'Connect, reauthorize, test and disconnect external accounts scoped to this store.', group: 'Integrations', scope: 'STORE', riskLevel: 'ELEVATED', accessMode: 'RESOURCE_STORE', dependencies: allOf(same('integrations.store.view')) },
  { key: 'integrations.store.use', label: 'Use store integrations', description: 'Permit features to operate through this store\u2019s connected accounts. Checked per consuming feature alongside its own permissions.', group: 'Integrations', scope: 'STORE', riskLevel: 'STANDARD', accessMode: 'RESOURCE_STORE', dependencies: allOf(same('integrations.store.view')) },
  { key: 'printing.settings.manage', label: 'Manage printing settings', description: "Change the store's invoice, label and report document configuration.", group: 'Printing', scope: 'STORE', riskLevel: 'STANDARD', accessMode: 'ACTIVE_STORE', dependencies: allOf(same('printing.settings.view')) },
  { key: 'price_tags.print', label: 'Print price tags', description: 'Print catalogue price tags.', group: 'Printing', scope: 'STORE', riskLevel: 'STANDARD', accessMode: 'ACTIVE_STORE' },

  { key: 'store.settings.view', label: 'View store settings', description: 'Read store configuration.', group: 'Store settings', scope: 'STORE', riskLevel: 'STANDARD', accessMode: 'ACTIVE_STORE' },
  { key: 'store.settings.manage', label: 'Manage store settings', description: 'Change store configuration.', group: 'Store settings', scope: 'STORE', riskLevel: 'STANDARD', accessMode: 'ACTIVE_STORE', dependencies: allOf(same('store.settings.view')) },
  { key: 'store.delivery.manage', label: 'Manage delivery charges', description: 'Change store delivery-charge groups, districts and rates.', group: 'Store settings', scope: 'STORE', riskLevel: 'STANDARD', accessMode: 'ACTIVE_STORE', dependencies: allOf(same('store.settings.view')) },
  { key: 'store.payments.manage', label: 'Manage store payment methods', description: 'Enable or disable COD, bKash and SSLCommerz for a store and manage its encrypted gateway credentials.', group: 'Store settings', scope: 'STORE', riskLevel: 'ELEVATED', accessMode: 'ACTIVE_STORE', dependencies: allOf(same('store.settings.view')) },

  { key: 'payments.view', label: 'View payments', description: 'Read courier payments for the store.', group: 'Payments', scope: 'STORE', riskLevel: 'STANDARD', accessMode: 'ACTIVE_STORE' },
  { key: 'payments.record', label: 'Record payments', description: 'Enter a courier payment reference by hand.', group: 'Payments', scope: 'STORE', riskLevel: 'STANDARD', accessMode: 'ACTIVE_STORE', dependencies: allOf(same('payments.view')) },
  { key: 'payments.import', label: 'Import payments', description: 'Import a provider payment report.', group: 'Payments', scope: 'STORE', riskLevel: 'STANDARD', accessMode: 'ACTIVE_STORE', dependencies: allOf(same('payments.view')) },
  { key: 'payments.verify', label: 'Verify payments', description: 'Verify a manual payment against the courier.', group: 'Payments', scope: 'STORE', riskLevel: 'STANDARD', accessMode: 'ACTIVE_STORE', dependencies: allOf(same('payments.view')) },
  { key: 'payments.sync', label: 'Sync payments', description: 'Re-sync courier payment snapshots.', group: 'Payments', scope: 'STORE', riskLevel: 'STANDARD', accessMode: 'ACTIVE_STORE', dependencies: allOf(same('payments.view')) },
  {
    key: 'payments.match',
    label: 'Match payments to orders',
    description: 'Associate courier payments with orders. Requires order access in every associated order’s store.',
    group: 'Payments',
    scope: 'STORE',
    riskLevel: 'STANDARD',
    accessMode: 'CROSS_STORE',
    dependencies: allOf(same('payments.view'), resource('orders.view')),
  },
  { key: 'payments.batches.view', label: 'View payment batches', description: 'Read payment batches.', group: 'Payment Batches', scope: 'STORE', riskLevel: 'STANDARD', accessMode: 'ACTIVE_STORE' },
  { key: 'payments.batches.create', label: 'Create payment batches', description: 'Create payment batches.', group: 'Payment Batches', scope: 'STORE', riskLevel: 'STANDARD', accessMode: 'ACTIVE_STORE', dependencies: allOf(same('payments.batches.view')) },
  { key: 'payments.batches.manage', label: 'Manage payment batches', description: 'Re-sync, edit or delete open payment batches.', group: 'Payment Batches', scope: 'STORE', riskLevel: 'STANDARD', accessMode: 'ACTIVE_STORE', dependencies: allOf(same('payments.batches.view')) },

  { key: 'expenses.view', label: 'View expenses', description: 'Read expenses.', group: 'Expenses', scope: 'STORE', riskLevel: 'STANDARD', accessMode: 'ACTIVE_STORE' },
  { key: 'expenses.create', label: 'Create expenses', description: 'Record expenses.', group: 'Expenses', scope: 'STORE', riskLevel: 'STANDARD', accessMode: 'ACTIVE_STORE', dependencies: allOf(same('expenses.view')) },
  { key: 'expenses.edit', label: 'Edit expenses', description: 'Edit recorded expenses.', group: 'Expenses', scope: 'STORE', riskLevel: 'STANDARD', accessMode: 'ACTIVE_STORE', dependencies: allOf(same('expenses.view')) },
  { key: 'expenses.delete', label: 'Delete expenses', description: 'Delete recorded expenses.', group: 'Expenses', scope: 'STORE', riskLevel: 'STANDARD', accessMode: 'ACTIVE_STORE', dependencies: allOf(same('expenses.view')) },

  { key: 'accounting_batches.view', label: 'View accounting batches', description: 'Read accounting batches.', group: 'Accounting Batches', scope: 'STORE', riskLevel: 'STANDARD', accessMode: 'ACTIVE_STORE' },
  { key: 'accounting_batches.create', label: 'Create accounting batches', description: 'Create accounting batches.', group: 'Accounting Batches', scope: 'STORE', riskLevel: 'STANDARD', accessMode: 'ACTIVE_STORE', dependencies: allOf(same('accounting_batches.view')) },
  { key: 'accounting_batches.finalize', label: 'Finalize accounting batches', description: 'Finalize and lock accounting batches.', group: 'Accounting Batches', scope: 'STORE', riskLevel: 'STANDARD', accessMode: 'ACTIVE_STORE', dependencies: allOf(same('accounting_batches.view')) },
  { key: 'accounting_batches.revert', label: 'Revert accounted batches', description: 'Revert an accounted batch.', group: 'Accounting Batches', scope: 'STORE', riskLevel: 'ELEVATED', accessMode: 'ACTIVE_STORE', dependencies: allOf(same('accounting_batches.view')) },
  { key: 'accounting_batches.delete', label: 'Delete accounting batches', description: 'Delete an unaccounted batch.', group: 'Accounting Batches', scope: 'STORE', riskLevel: 'STANDARD', accessMode: 'ACTIVE_STORE', dependencies: allOf(same('accounting_batches.view')) },

  { key: 'reports.sales.view', label: 'View sales reports', description: 'Read sales reports for authorized stores.', group: 'Insight', scope: 'STORE', riskLevel: 'STANDARD', accessMode: 'ASSIGNED_STORES' },
  { key: 'reports.dispatch.view', label: 'View dispatch reports', description: 'Read dispatch reports for authorized stores.', group: 'Insight', scope: 'STORE', riskLevel: 'STANDARD', accessMode: 'ASSIGNED_STORES' },
  { key: 'reports.returns.view', label: 'View return reports', description: 'Read return reports for authorized stores.', group: 'Insight', scope: 'STORE', riskLevel: 'STANDARD', accessMode: 'ASSIGNED_STORES' },
  { key: 'reports.purchases.view', label: 'View purchase reports', description: 'Read purchase reports for authorized stores.', group: 'Insight', scope: 'STORE', riskLevel: 'STANDARD', accessMode: 'ASSIGNED_STORES' },
  { key: 'reports.inventory.view', label: 'View inventory reports', description: 'Read inventory reports for authorized stores.', group: 'Insight', scope: 'STORE', riskLevel: 'STANDARD', accessMode: 'ASSIGNED_STORES' },
  { key: 'reports.courier.view', label: 'View courier reports', description: 'Read courier reports for authorized stores.', group: 'Insight', scope: 'STORE', riskLevel: 'STANDARD', accessMode: 'ASSIGNED_STORES' },
  { key: 'reports.payments.view', label: 'View payment reports', description: 'Read payment reports for authorized stores.', group: 'Insight', scope: 'STORE', riskLevel: 'STANDARD', accessMode: 'ASSIGNED_STORES' },
  { key: 'reports.financials.view', label: 'View financial reports', description: 'Read financial reports for authorized stores.', group: 'Insight', scope: 'STORE', riskLevel: 'STANDARD', accessMode: 'ASSIGNED_STORES' },
  {
    key: 'reports.export',
    label: 'Export reports',
    description: 'Export report data the user is already authorized to view. Each export re-checks the requested report family.',
    group: 'Insight',
    scope: 'STORE',
    riskLevel: 'STANDARD',
    accessMode: 'ASSIGNED_STORES',
    dependencies: anyOf(...reportFamilyRequirements()),
  },
  {
    key: 'reports.profit',
    label: 'View profit figures',
    description: 'Adds sensitive profit figures to an applicable report family. Does not grant unrelated families.',
    group: 'Insight',
    scope: 'STORE',
    riskLevel: 'ELEVATED',
    accessMode: 'ASSIGNED_STORES',
    dependencies: anyOf(...reportFamilyRequirements()),
  },
  { key: 'audit.accounting', label: 'View accounting audit', description: 'Read financial summaries and accounting audit records.', group: 'Insight', scope: 'STORE', riskLevel: 'STANDARD', accessMode: 'ASSIGNED_STORES' },
];

export const ALL_PERMISSION_KEYS: PermissionKey[] = PERMISSIONS.map((permission) => permission.key);

const DEFINITION_BY_KEY = new Map<string, PermissionDefinition>(PERMISSIONS.map((permission) => [permission.key, permission]));

export function permissionDefinition(key: string): PermissionDefinition | undefined {
  return DEFINITION_BY_KEY.get(key);
}

export function isKnownPermission(key: string): key is PermissionKey {
  return DEFINITION_BY_KEY.has(key);
}

export function permissionScope(key: PermissionKey): PermissionScope {
  const definition = DEFINITION_BY_KEY.get(key);
  if (!definition) throw new Error(`Unknown permission "${key}"`);
  return definition.scope;
}

export function isElevated(key: PermissionKey): boolean {
  return DEFINITION_BY_KEY.get(key)?.riskLevel === 'ELEVATED';
}

/** Only Super Administrators may hold SYSTEM permissions. */
export function isSystemPermission(key: PermissionKey): boolean {
  return DEFINITION_BY_KEY.get(key)?.riskLevel === 'SYSTEM';
}

export const ELEVATED_PERMISSION_KEYS = new Set<PermissionKey>(PERMISSIONS.filter((p) => p.riskLevel === 'ELEVATED').map((p) => p.key));
export const SYSTEM_PERMISSION_KEYS = new Set<PermissionKey>(PERMISSIONS.filter((p) => p.riskLevel === 'SYSTEM').map((p) => p.key));
export const PERMISSION_GROUPS: string[] = Array.from(new Set(PERMISSIONS.map((permission) => permission.group)));

export const GLOBAL_PERMISSION_KEYS = new Set<PermissionKey>(PERMISSIONS.filter((p) => p.scope === 'GLOBAL').map((p) => p.key));
export const STORE_PERMISSION_KEYS = new Set<PermissionKey>(PERMISSIONS.filter((p) => p.scope === 'STORE').map((p) => p.key));

// ---------------------------------------------------------------------------
// Dependency evaluation
// ---------------------------------------------------------------------------

export type PermissionLookup = ReadonlySet<PermissionKey> | readonly PermissionKey[];

/** Reads a user's global permissions. Store permissions are never read here. */
export type GlobalPermissionReader = (key: PermissionKey) => boolean;
/** Reads a user's permissions for one specific store. */
export type StorePermissionReader = (storeId: string, key: PermissionKey) => boolean;

export type DependencyContext = {
  /** The store the dependent operation targets (SAME_STORE / ACTIVE_STORE). */
  activeStoreId?: string | null;
  /** The store that owns the resource being touched (RESOURCE_STORE). */
  resourceStoreId?: string | null;
  /** Store IDs where the user holds ANY_AUTHORIZED_STORE prerequisites. */
  authorizedStoreIds?: readonly string[];
};

export type DependencyResult = {
  satisfied: boolean;
  /** Human-readable explanations for every unsatisfied prerequisite. */
  missing: string[];
};

function describeRequirement(requirement: PermissionRequirement): string {
  const scopeLabel =
    requirement.scope === 'GLOBAL'
      ? 'global role'
      : requirement.scope === 'SAME_STORE'
        ? 'the same store'
        : requirement.scope === 'ACTIVE_STORE'
          ? 'the active store'
          : requirement.scope === 'RESOURCE_STORE'
            ? "the record's store"
            : 'at least one assigned store';
  return `${requirement.key} (${scopeLabel})`;
}

/**
 * Evaluates a permission's dependency group.
 *
 * The shape of the group decides AND/OR; arrays never do. Unknown keys and
 * out-of-scope prerequisites are reported as missing rather than silently
 * passing, so a stale catalogue entry cannot weaken a check.
 */
export function evaluateDependencies(
  key: PermissionKey,
  context: {
    globalHas: GlobalPermissionReader;
    storeHas: (storeId: string, key: PermissionKey) => boolean;
    dependencyContext?: DependencyContext;
  },
): DependencyResult {
  const definition = DEFINITION_BY_KEY.get(key);
  if (!definition) return { satisfied: false, missing: [`Unknown permission "${key}".`] };
  const group = definition.dependencies;
  if (!group) return { satisfied: true, missing: [] };

  const dep = context.dependencyContext ?? {};
  const missing: string[] = [];

  const holds = (requirement: PermissionRequirement): boolean => {
    if (!isKnownPermission(requirement.key)) return false;
    switch (requirement.scope) {
      case 'GLOBAL':
        return context.globalHas(requirement.key);
      case 'SAME_STORE':
      case 'ACTIVE_STORE': {
        const storeId = requirement.scope === 'SAME_STORE' ? dep.activeStoreId : dep.activeStoreId;
        if (!storeId) return false;
        return context.storeHas(storeId, requirement.key);
      }
      case 'RESOURCE_STORE': {
        if (!dep.resourceStoreId) return false;
        return context.storeHas(dep.resourceStoreId, requirement.key);
      }
      case 'ANY_AUTHORIZED_STORE':
        return (dep.authorizedStoreIds ?? []).some((storeId) => context.storeHas(storeId, requirement.key));
    }
  };

  if (group.mode === 'allOf') {
    for (const requirement of group.requires) if (!holds(requirement)) missing.push(describeRequirement(requirement));
    return { satisfied: missing.length === 0, missing };
  }

  const satisfied = group.requires.some(holds);
  if (!satisfied) missing.push(`one of: ${group.requires.map(describeRequirement).join(', ')}`);
  return { satisfied, missing };
}

/**
 * The `allOf` prerequisites a permission declares, in catalogue order. Empty
 * when it declares none, and empty for an `anyOf` group — an alternative group
 * is never expanded wholesale.
 */
export function requiredAllOfKeysFor(key: PermissionKey): PermissionKey[] {
  const group = DEFINITION_BY_KEY.get(key)?.dependencies;
  if (!group || group.mode !== 'allOf') return [];
  return group.requires.map((requirement) => requirement.key).filter((candidate) => isKnownPermission(candidate));
}

/** The alternatives of an `anyOf` group, in catalogue order. */
export function anyOfAlternativesFor(key: PermissionKey): PermissionKey[] {
  const group = DEFINITION_BY_KEY.get(key)?.dependencies;
  if (!group || group.mode !== 'anyOf') return [];
  return group.requires.map((requirement) => requirement.key).filter((candidate) => isKnownPermission(candidate));
}

/**
 * Expands a permission's `allOf` prerequisites transitively into the set of
 * keys that must also be present for it to be usable.
 *
 * Only `allOf` edges are followed. An `anyOf` group is an *alternative*, so
 * returning every branch here would silently grant permissions nobody asked
 * for; the administrator (or a caller that supplies an explicit choice) picks
 * one instead. Cross-scope prerequisites are included in the result: the caller
 * decides which role is allowed to hold them.
 */
export function requiredKeysFor(
  key: PermissionKey,
  choices: Readonly<Partial<Record<string, PermissionKey>>> = {},
): PermissionKey[] {
  if (!isKnownPermission(key)) return [];
  const out = new Set<PermissionKey>();
  const walk = (current: PermissionKey, seen: Set<PermissionKey>) => {
    if (seen.has(current)) return;
    seen.add(current);
    const next = DEFINITION_BY_KEY.get(current)?.dependencies;
    if (!next) return;
    if (next.mode === 'allOf') {
      for (const requirement of next.requires) {
        if (!isKnownPermission(requirement.key)) continue;
        out.add(requirement.key);
        walk(requirement.key, seen);
      }
      return;
    }
    // anyOf: follow only the alternative the caller chose, if it is one.
    const chosen = choices[current];
    if (chosen && next.requires.some((requirement) => requirement.key === chosen)) {
      out.add(chosen);
      walk(chosen, seen);
    }
  };
  walk(key, new Set());
  out.delete(key);
  return [...out];
}

// ---------------------------------------------------------------------------
// Catalogue validation
// ---------------------------------------------------------------------------

export type CatalogueProblem = { key: string; problem: string };

/**
 * Structural checks over the catalogue itself: unknown prerequisite keys,
 * scope mismatches between a permission and its prerequisites, and cycles.
 * Run by unit tests so a bad edit cannot ship.
 */
export function validateCatalogue(): CatalogueProblem[] {
  const problems: CatalogueProblem[] = [];

  for (const definition of PERMISSIONS) {
    if (!definition.group) problems.push({ key: definition.key, problem: 'missing group' });
    if (!definition.label) problems.push({ key: definition.key, problem: 'missing label' });
    if (!definition.description) problems.push({ key: definition.key, problem: 'missing description' });
    const group = definition.dependencies;
    if (!group) continue;
    if (group.requires.length === 0) problems.push({ key: definition.key, problem: 'empty dependency group' });
    for (const requirement of group.requires) {
      const target = DEFINITION_BY_KEY.get(requirement.key);
      if (!target) {
        problems.push({ key: definition.key, problem: `unknown prerequisite "${requirement.key}"` });
        continue;
      }
      // A GLOBAL prerequisite must be a GLOBAL permission and vice versa: the
      // declared scope of the prerequisite decides where it is checked.
      if (requirement.scope === 'GLOBAL' && target.scope !== 'GLOBAL') {
        problems.push({ key: definition.key, problem: `prerequisite "${requirement.key}" is not GLOBAL` });
      }
      if (requirement.scope !== 'GLOBAL' && target.scope !== 'STORE') {
        problems.push({ key: definition.key, problem: `prerequisite "${requirement.key}" is not a STORE permission` });
      }
    }
  }

  // Cycle detection over the transitive prerequisite graph.
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const visit = (key: string, path: string[]) => {
    if (visited.has(key)) return;
    if (visiting.has(key)) {
      problems.push({ key, problem: `dependency cycle: ${[...path, key].join(' -> ')}` });
      return;
    }
    visiting.add(key);
    const definition = DEFINITION_BY_KEY.get(key);
    for (const requirement of definition?.dependencies?.requires ?? []) visit(requirement.key, [...path, key]);
    visiting.delete(key);
    visited.add(key);
  };
  for (const definition of PERMISSIONS) visit(definition.key, []);

  return problems;
}

// ---------------------------------------------------------------------------
// Scope-aware dependency graph
// ---------------------------------------------------------------------------

export type ScopeDependencyGraph = {
  /** Prerequisites declared with `allOf`, in catalogue order. */
  allOf: PermissionKey[];
  /** Alternatives of an `anyOf` group, in catalogue order. Never granted wholesale. */
  anyOf: PermissionKey[];
};

/**
 * The prerequisites a permission declares, grouped the way the dependency model
 * needs them: `allOf` (every one required) and `anyOf` (exactly one chosen).
 *
 * Scope is *not* used to filter here — the caller decides whether a prerequisite
 * may be granted inside a role of its own scope or has to be satisfied by the
 * user's other scope. Keeping that decision out of the catalogue is what stops
 * a Store Role from ever adding a Global permission to itself.
 */
export function dependencyGraphFor(key: PermissionKey): ScopeDependencyGraph {
  const group = DEFINITION_BY_KEY.get(key)?.dependencies;
  if (!group) return { allOf: [], anyOf: [] };
  const known = group.requires.map((requirement) => requirement.key).filter((candidate) => isKnownPermission(candidate));
  return group.mode === 'allOf' ? { allOf: known, anyOf: [] } : { allOf: [], anyOf: known };
}

/**
 * Which scope each declared prerequisite belongs to. The dependency model uses
 * this to separate "grantable inside this role" from "external requirement".
 */
export function requirementScopeOf(requirementKey: PermissionKey): PermissionScope | null {
  const definition = DEFINITION_BY_KEY.get(requirementKey);
  return definition ? definition.scope : null;
}

/** The raw requirement entries of a permission's dependency group, in catalogue order. */
export function dependencyRequirementsFor(key: PermissionKey): PermissionRequirement[] {
  const group = DEFINITION_BY_KEY.get(key)?.dependencies;
  if (!group) return [];
  return group.requires.filter((requirement) => isKnownPermission(requirement.key));
}

/** The essential invariant from spec 5.2, checked by tests and the role editor. */
export function orderCreationRequiresStockView(): boolean {
  const group = DEFINITION_BY_KEY.get('orders.create')?.dependencies;
  return Boolean(group && group.mode === 'allOf' && group.requires.some((r) => r.key === 'inventory.stock.view' && r.scope === 'SAME_STORE'));
}
