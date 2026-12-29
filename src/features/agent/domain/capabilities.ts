/**
 * MCP capability model.
 *
 * A tool call is authorized only when ALL of these hold:
 *  1. The caller presented a valid BMS agent service credential.
 *  2. The tool's capability is enabled below (the agent's explicit,
 *     code-reviewed capability ceiling — an admin/super-admin bypass on the
 *     underlying user never widens it).
 *  3. The effective BMS actor (agent service user, or the assertion-verified
 *     human) holds the underlying BMS permission, checked again inside the
 *     application services and business commands themselves.
 *  4. Decision/execution tools additionally require a verified human
 *     identity assertion — the agent service identity alone can propose and
 *     read, never approve its own proposals.
 */

export const MCP_CAPABILITIES = [
  'products.read',
  'products.propose_content',
  'products.propose_media',
  'media.search',
  'approvals.read',
  'approvals.decide_human',
  'sales.read',
  'inventory.read',
  'purchases.read',
] as const;

export type McpCapability = (typeof MCP_CAPABILITIES)[number];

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
  RATE_LIMITED: 'RATE_LIMITED',
  INTERNAL_ERROR: 'INTERNAL_ERROR',
} as const;

export type McpErrorCode = (typeof MCP_ERROR_CODES)[keyof typeof MCP_ERROR_CODES];
