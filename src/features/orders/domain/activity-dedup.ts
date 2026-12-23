/**
 * Activity-history deduplication for order status records.
 *
 * One logical status event can end up persisted twice by two writer paths — the
 * most visible case is a user-attributed record (badged `Status history`)
 * sitting next to its system-stamped twin (badged `Status history · System`)
 * for the very same transition. Only records that are provably the same
 * logical event are collapsed here, so nothing legitimate is lost:
 *
 *   - repeated transitions at different times keep their own rows (different
 *     timestamps);
 *   - distinct line-level transitions keep their own rows (different line
 *     references or quantities — including inherited split history);
 *   - different scopes are never merged into one another;
 *   - standalone system-generated events stay visible;
 *   - courier and webhook events (`COURIER` scope) and attention events
 *     (`ATTENTION` scope) are never touched by this collapse.
 *
 * Records are collapsed only when they share the order, scope, line reference,
 * transition, quantity, actor and the exact transaction timestamp — the shape
 * of one logical event written twice — and the user-attributed record is the
 * one kept, so actor, reason, quantity, line reference and timestamp stay
 * exactly as recorded.
 */

export type StatusHistoryEventLike = {
  id: string;
  scope: string;
  orderLineId: string | null;
  fromStatus: string | null;
  toStatus: string;
  quantity: number | null;
  actorId?: string | null;
  actorName: string | null;
  isSystem: boolean;
  createdAt: Date | string;
};

/** Scopes whose duplicate records may be collapsed. Courier/webhook and attention history is audit evidence and stays untouched. */
const COLLAPSIBLE_SCOPES = new Set(['ORDER', 'LINE']);

const timestampOf = (value: Date | string): string => (value instanceof Date ? value.getTime().toString() : new Date(value).getTime().toString());

const eventIdentity = (row: StatusHistoryEventLike): string => [
  row.scope,
  row.orderLineId ?? '',
  row.fromStatus ?? '',
  row.toStatus,
  row.quantity ?? '',
  row.actorId ?? '',
  row.actorName ?? '',
  timestampOf(row.createdAt),
].join('\u0000');

/**
 * Returns the same records with provable duplicates collapsed to one row each.
 * The user-attributed (`isSystem: false`) record of a duplicated event is kept;
 * an event recorded only by system writers keeps its first row. Input order is
 * otherwise preserved.
 */
export function collapseDuplicateStatusEvents<T extends StatusHistoryEventLike>(rows: readonly T[]): T[] {
  const keptByIdentity = new Map<string, T>();
  const droppedIds = new Set<string>();
  for (const row of rows) {
    if (!COLLAPSIBLE_SCOPES.has(row.scope)) continue;
    const key = eventIdentity(row);
    const kept = keptByIdentity.get(key);
    if (!kept) {
      keptByIdentity.set(key, row);
      continue;
    }
    // Same logical event recorded twice: prefer the user-attributed record.
    if (kept.isSystem && !row.isSystem) {
      keptByIdentity.set(key, row);
      droppedIds.add(kept.id);
      droppedIds.delete(row.id);
    } else {
      droppedIds.add(row.id);
    }
  }
  return rows.filter((row) => !droppedIds.has(row.id));
}
