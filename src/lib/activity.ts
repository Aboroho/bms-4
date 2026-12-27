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
  // Column widths are fixed (see ActivityLog in schema.prisma); an overlong
  // audit label must never fail the operation being audited. Truncation is
  // BYTE-aware: under a SQL_ASCII database PostgreSQL counts VARCHAR(n) in
  // bytes, so a multibyte character (e.g. an em dash) can push an 80-char
  // string past VARCHAR(80) even though it fits under UTF-8 semantics.
  const fit = (value: string | null | undefined, maxBytes: number): string | null | undefined => {
    if (value == null || Buffer.byteLength(value, 'utf8') <= maxBytes) return value;
    let out = '';
    for (const ch of value) {
      if (Buffer.byteLength(out + ch, 'utf8') > maxBytes) break;
      out += ch;
    }
    return out;
  };
  await tx.activityLog.create({
    data: {
      actorId: actor.actorId,
      actorName: fit(actor.actorName, 150),
      isSystem: actor.isSystem,
      module: fit(input.module, 40)!,
      action: fit(input.action, 80)!,
      entityType: fit(input.entityType, 40)!,
      entityId: fit(input.entityId ?? null, 60),
      entityRef: fit(input.entityRef ?? null, 80),
      reason: fit(input.reason ?? null, 500),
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
