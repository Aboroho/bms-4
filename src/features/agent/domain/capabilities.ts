/**
 * MCP capability model (single-admin agent).
 *
 * The BMS MCP endpoint authenticates ONE dedicated service API key. There
 * is no per-user identity, no Telegram identity, and no BMS agent user
 * account: the Telegram gateway controls who may reach the bot, and BMS
 * authenticates the integration itself.
 *
 * Authorization is layered and every layer is enforced in the runtime path
 * (tool descriptions are documentation, never authorization):
 *
 *  1. Service credential — `Authorization: Bearer <key>` (previous key also
 *     accepted during rotation), constant-time compared in auth.ts.
 *  2. Capability ceiling — the map below. `wrap()` in the MCP server checks
 *     the calling tool's capability BEFORE the tool body runs; a capability
 *     not listed here does not exist.
 *  3. Tool-level BMS permissions — the synthetic agent actor carries only
 *     the read/propose permissions its queries need (see auth.ts). Product
 *     changes still require human approval via the BMS approval interface;
 *     the service key can never approve or execute its own proposals.
 */

export const MCP_CAPABILITIES = [
  // All-store reads
  'orders.read',
  'products.read',
  'customers.read',
  'purchases.read',
  'inventory.read',
  'sales.read',
  'approvals.read',
  // Proposals (approval-store writes only — never direct product mutation)
  'products.propose_content',
  'products.propose_media',
  'products.propose_catalogue',
  // Media-library operations (no approval workflow; no deletion capability).
  // Browse/inspect serves list/search/folder inspection; view serves the
  // actual image bytes. Every media tool body ALSO checks the matching
  // BMS\' media.* permission on the agent actor (server-side, per call).
  'media.list',
  'media.view',
  'media.search',
  'media.rename',
  'media.folder_manage',
  'media.upload',
  'media.move',
  'media.batch',
] as const;

export type McpCapability = (typeof MCP_CAPABILITIES)[number];

/**
 * The single routing table from MCP tool name to its required capability.
 * `wrap()` in infrastructure/mcp-server.ts consults this map for EVERY tool
 * call; registering a tool without an entry here is a programming error and
 * fails loudly at startup.
 */
export const TOOL_CAPABILITIES: Record<string, McpCapability> = {
  search_orders: 'orders.read',
  get_order: 'orders.read',
  search_products: 'products.read',
  get_product: 'products.read',
  search_customers: 'customers.read',
  get_customer: 'customers.read',
  search_purchases: 'purchases.read',
  get_purchase: 'purchases.read',
  get_sales_summary: 'sales.read',
  get_product_sales: 'sales.read',
  get_regional_product_demand: 'sales.read',
  get_marketing_recommendations: 'sales.read',
  get_purchase_recommendations: 'purchases.read',
  get_stock: 'inventory.read',
  get_inventory_movements: 'inventory.read',
  get_rack_location: 'inventory.read',
  prepare_product_content_update: 'products.propose_content',
  prepare_product_media_update: 'products.propose_media',
  prepare_product_classification_update: 'products.propose_catalogue',
  prepare_product_status_update: 'products.propose_catalogue',
  prepare_product_stock_policy_update: 'products.propose_catalogue',
  prepare_product_variant_media_update: 'products.propose_catalogue',
  list_media: 'media.list',
  search_media: 'media.list',
  list_media_folders: 'media.list',
  get_media_folder: 'media.list',
  get_media: 'media.list',
  view_media: 'media.view',
  search_product_images: 'media.search',
  create_media_folder: 'media.folder_manage',
  rename_media: 'media.rename',
  rename_folder: 'media.folder_manage',
  upload_media: 'media.upload',
  upload_media_from_url: 'media.upload',
  upload_media_batch: 'media.upload',
  move_media: 'media.move',
  media_batch: 'media.batch',
  get_pending_approval: 'approvals.read',
} as const;

/** Error codes surfaced in the MCP response envelope (stable contract). */
export const MCP_ERROR_CODES = {
  UNAUTHENTICATED: 'UNAUTHENTICATED',
  FORBIDDEN: 'FORBIDDEN',
  NOT_FOUND: 'NOT_FOUND',
  VALIDATION_ERROR: 'VALIDATION_ERROR',
  APPROVAL_REQUIRED: 'APPROVAL_REQUIRED',
  APPROVAL_EXPIRED: 'APPROVAL_EXPIRED',
  APPROVAL_ALREADY_USED: 'APPROVAL_ALREADY_USED',
  PROPOSAL_CONFLICT: 'PROPOSAL_CONFLICT',
  RESOURCE_VERSION_CONFLICT: 'RESOURCE_VERSION_CONFLICT',
  CONFLICT: 'CONFLICT',
  DEPENDENCY_FAILED: 'DEPENDENCY_FAILED',
  SKIPPED: 'SKIPPED',
  RATE_LIMITED: 'RATE_LIMITED',
  INTERNAL_ERROR: 'INTERNAL_ERROR',
} as const;

export type McpErrorCode = (typeof MCP_ERROR_CODES)[keyof typeof MCP_ERROR_CODES];
