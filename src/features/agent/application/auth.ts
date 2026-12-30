import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';

import { prisma } from '@/lib/db';
import type { PermissionKey } from '@/lib/permissions/catalogue';
import type { SessionUser, StoreRoleAssignment } from '@/lib/auth/session';
import { McpAuthError } from './errors';

/**
 * MCP authentication — single dedicated service API key.
 *
 * The agent serves one administrator; Telegram bot access control lives in
 * the Hermes/Telegram configuration, outside BMS. BMS therefore does NOT
 * identify Telegram users, does NOT require signed identity assertions,
 * and does NOT need a BMS user account for the agent. Every request must
 * present `Authorization: Bearer <key>` (or `x-bms-agent-token`), compared
 * in constant time (SHA-256 digests, so length leaks nothing) against
 * `BMS_AGENT_API_KEY` — plus `BMS_AGENT_API_KEY_PREVIOUS` while a rotation
 * window is open. Secrets never enter logs or responses.
 *
 * Tool services run as a synthetic in-memory actor (`createAgentActor`):
 * no database user exists for the agent. The actor is deliberately NOT a
 * super-admin — it carries only the read/propose permissions the agent's
 * fixed query set needs, and approvals it creates are recorded with
 * actorType AGENT and approved/executed later by authenticated BMS
 * administrators through the approval interface.
 */

export const AGENT_ACTOR_ID = 'bms-agent';
export const AGENT_ACTOR_LABEL = 'BMS Agent (MCP)';

export type McpActorContext = {
  actor: SessionUser;
  correlationId: string;
};

const AGENT_GLOBAL_PERMISSIONS: PermissionKey[] = [
  'products.view',
  'products.lookup',
  'products.content.edit',
  'products.media.manage',
  'products.stock_policy.manage',
  'products.archive',
  'products.restore',
  'costs.view',
  'approvals.view',
];

/**
 * Media-library permissions for the agent actor, configurable per
 * deployment through BMS_AGENT_MEDIA_PERMISSIONS (comma-separated).
 *
 * Grantable keys map one-to-one to the MCP media categories:
 * media.read (browse/search/inspect/view), media.write (binary upload),
 * media.rename (rename files), media.move (move files), and
 * media.folder_manage (create/rename folders). The legacy umbrella key
 * media.edit expands to rename+move+folder_manage for deployments that
 * configured it before the granular keys existed. Delete, restore,
 * permanent-delete, and settings keys can never be granted this way —
 * there is no MCP deletion tool. Unset means the historical default
 * (every category, matching usage before granular grants existed); an
 * explicitly empty value grants none. media.read is added automatically
 * when any mutation key is granted because the catalogue declares it as
 * their dependency. Every media tool handler re-checks the specific key
 * it needs, so granting one ability never silently implies another.
 */
const AGENT_MEDIA_PERMISSION_KEYS = [
  'media.read',
  'media.write',
  'media.rename',
  'media.move',
  'media.folder_manage',
] as const;

export function agentMediaPermissionsFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): PermissionKey[] {
  const raw = env.BMS_AGENT_MEDIA_PERMISSIONS;
  if (raw === undefined) return [...AGENT_MEDIA_PERMISSION_KEYS];
  const granted = new Set<PermissionKey>();
  for (const part of raw.split(',')) {
    const key = part.trim() as PermissionKey;
    if (key === 'media.edit') {
      granted.add('media.rename');
      granted.add('media.move');
      granted.add('media.folder_manage');
    } else if ((AGENT_MEDIA_PERMISSION_KEYS as readonly string[]).includes(key)) {
      granted.add(key);
    }
  }
  if (
    granted.has('media.write') ||
    granted.has('media.rename') ||
    granted.has('media.move') ||
    granted.has('media.folder_manage')
  ) {
    granted.add('media.read');
  }
  return AGENT_MEDIA_PERMISSION_KEYS.filter((key) => granted.has(key));
}

/** Store-scoped read keys the agent actor holds in every store. */
const AGENT_STORE_PERMISSIONS: PermissionKey[] = [
  'inventory.stock.view',
  'inventory.view',
  'inventory.racks.view',
  'reports.sales.view',
  'reports.purchases.view',
  'reports.inventory.view',
];

export function createAgentActor(storeRoles: StoreRoleAssignment[] = []): SessionUser {
  const permissions = new Set<PermissionKey>([...AGENT_GLOBAL_PERMISSIONS, ...agentMediaPermissionsFromEnv()]);
  return {
    id: AGENT_ACTOR_ID,
    name: AGENT_ACTOR_LABEL,
    email: '',
    username: 'bms-agent',
    phone: null,
    image: null,
    isSuperAdmin: false,
    globalRoleId: null,
    globalRoleName: 'BMS Agent',
    globalPermissions: permissions,
    globalDirectPermissions: permissions,
    storeRoles,
    activeStoreId: null,
    mustChangePassword: false,
    themePreference: null,
  };
}

/**
 * The agent reads across ALL stores. Queries that resolve visibility from
 * store roles (stock, racks) receive a per-request actor whose roles cover
 * every active store with read-only inventory/report keys. Built from the
 * live store list so new stores are covered automatically; ordinary staff
 * store scoping is untouched.
 */
export async function createAllStoreAgentActor(): Promise<SessionUser> {
  // ALL stores, including inactive ones: historical inventory/movement
  // reads must keep working for deactivated stores. This grants read
  // visibility only (store-scoped read permissions below); ordinary staff
  // store assignments are unaffected.
  const stores = await prisma.store.findMany({
    where: { deletedAt: null },
    select: { id: true, name: true },
    orderBy: { name: 'asc' },
  });
  const permissions = new Set<PermissionKey>(AGENT_STORE_PERMISSIONS);
  const storeRoles: StoreRoleAssignment[] = stores.map((store) => ({
    storeId: store.id,
    roleId: 'bms-agent',
    roleName: 'BMS Agent (all stores)',
    permissions,
    directPermissions: permissions,
  }));
  return createAgentActor(storeRoles);
}

function digest(value: string): Buffer {
  return createHash('sha256').update(value, 'utf8').digest();
}

function tokenMatches(candidate: string, configured: string): boolean {
  return timingSafeEqual(digest(candidate), digest(configured));
}

export function serviceTokenAccepted(candidate: string | null, env: Record<string, string | undefined> = process.env): boolean {
  if (!candidate) return false;
  const keys = [env.BMS_AGENT_API_KEY, env.BMS_AGENT_API_KEY_PREVIOUS].filter(
    (key): key is string => Boolean(key && key.trim()),
  );
  if (keys.length === 0) return false;
  return keys.some((key) => tokenMatches(candidate.trim(), key.trim()));
}

export function extractServiceToken(headers: Headers): string | null {
  const authorization = headers.get('authorization');
  if (authorization?.toLowerCase().startsWith('bearer ')) {
    return authorization.slice(7).trim() || null;
  }
  return headers.get('x-bms-agent-token')?.trim() || null;
}

export function authenticateMcpRequest(
  headers: Headers,
  env: Record<string, string | undefined> = process.env,
): McpActorContext {
  const correlationId = headers.get('x-request-id')?.trim().slice(0, 80) || randomUUID();

  if (!env.BMS_AGENT_API_KEY?.trim()) {
    throw new McpAuthError('INTERNAL_ERROR', 'The MCP endpoint is disabled: BMS_AGENT_API_KEY is not configured.', 503);
  }
  if (!serviceTokenAccepted(extractServiceToken(headers), env)) {
    throw new McpAuthError('UNAUTHENTICATED', 'A valid BMS agent service credential is required.', 401);
  }
  return { actor: createAgentActor(), correlationId };
}

/**
 * Fixed-window rate limiting per actor (in-memory, per instance). The
 * deployment is a single BMS instance; the limit is an abuse brake, not a
 * distributed quota. Limit: BMS_MCP_RATE_LIMIT_PER_MINUTE (default 120).
 */
const buckets = new Map<string, number[]>();

export function checkMcpRateLimit(
  actorKey: string,
  env: Record<string, string | undefined> = process.env,
  now: number = Date.now(),
): boolean {
  const parsed = Number.parseInt(env.BMS_MCP_RATE_LIMIT_PER_MINUTE ?? '', 10);
  const limit = Number.isFinite(parsed) && parsed > 0 ? Math.min(parsed, 10_000) : 120;
  const windowStart = now - 60_000;
  const recent = (buckets.get(actorKey) ?? []).filter((t) => t > windowStart);
  if (recent.length >= limit) {
    buckets.set(actorKey, recent);
    return false;
  }
  recent.push(now);
  buckets.set(actorKey, recent);
  if (buckets.size > 1000) {
    for (const [key, stamps] of buckets) {
      if (stamps.every((t) => t <= windowStart)) buckets.delete(key);
    }
  }
  return true;
}
