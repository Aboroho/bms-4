import 'server-only';

import type { Tx } from '@/lib/db';
import { prisma } from '@/lib/db';
import type { SessionUser } from '@/lib/auth/session';


/**
 * Immutable activity history. Every important action, override, permission
 * denial and reason-bearing operation writes one entry. Entries are never
 * edited or deleted; there is deliberately no update/delete API.
 */
export type ActivityInput = {
  module: string;
  action: string;
  entityType: string;
  entityId?: string | null;
  entityRef?: string | null;
  reason?: string | null;
  beforeData?: unknown;
  afterData?: unknown;
  storeId?: string | null;
  metadata?: unknown;
};

export function systemActor(): { actorId: string | null; actorName: string; isSystem: true } {
  return { actorId: null, actorName: 'System', isSystem: true };
}

function actorOf(user?: SessionUser | null) {
  if (!user) return systemActor();
  return { actorId: user.id, actorName: user.name, isSystem: false };
}

const REDACTED_KEYS = /password|secret|token|apiKey|apiSecret/i;

export function sanitizeSnapshot(value: unknown): unknown {
  if (!value || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(sanitizeSnapshot);
  const out: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
    if (REDACTED_KEYS.test(key)) out[key] = '[redacted]';
    else if (val && typeof val === 'object' && !(val instanceof Date)) out[key] = sanitizeSnapshot(val);
    else out[key] = val;
  }
  return out;
}

export async function recordActivity(
  tx: Tx | typeof prisma,
  user: SessionUser | null,
  input: ActivityInput,
): Promise<void> {
  const actor = actorOf(user);
  await tx.activityLog.create({
    data: {
      actorId: actor.actorId,
      actorName: actor.actorName,
      isSystem: actor.isSystem,
      module: input.module,
      action: input.action,
      entityType: input.entityType,
      entityId: input.entityId ?? null,
      entityRef: input.entityRef ?? null,
      reason: input.reason ?? null,
      beforeData: input.beforeData === undefined ? undefined : (sanitizeSnapshot(input.beforeData) as object),
      afterData: input.afterData === undefined ? undefined : (sanitizeSnapshot(input.afterData) as object),
      storeId: input.storeId ?? null,
      metadata: input.metadata === undefined ? undefined : (sanitizeSnapshot(input.metadata) as object),
    },
  });
}

/** Logs an authorization denial so attempted overrides are auditable. */
export async function recordPermissionDenied(
  user: SessionUser | null,
  detail: { module: string; action: string; entityType: string; entityId?: string; required: string[] },
): Promise<void> {
  await recordActivity(prisma, user, {
    module: detail.module,
    action: 'PERMISSION_DENIED',
    entityType: detail.entityType,
    entityId: detail.entityId ?? null,
    reason: `Required permission: ${detail.required.join(', ')}`,
    metadata: { required: detail.required },
  });
}
