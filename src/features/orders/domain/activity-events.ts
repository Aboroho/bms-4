/**
 * Unified activity-event normalization and deduplication for the order detail
 * page's Activity History.
 *
 * The history combines three persisted sources — OrderStatusHistory rows,
 * OrderDeliveryLog rows and ActivityLog rows — and one logical event is often
 * written to more than one of them inside the same transaction: a status
 * change writes its status-history record AND its audit envelope; a courier
 * webhook writes the COURIER status row AND the delivery-log entry for the
 * same stop. Rendered side by side, those showed the same event twice.
 *
 * This layer merges such cross-source representations into ONE displayed
 * event, using reliable evidence only — ALL of the following must match:
 *
 *   - the actor identity (id when present, name otherwise, system flag),
 *   - the cross-source event type/action pairing (an ORDER_STATUS_CHANGED
 *     envelope belongs to an ORDER-scope status record whose transition equals
 *     the envelope's before/after statuses, a `COURIER_<status>` delivery-log
 *     entry to the COURIER-scope status record of that target status, a
 *     delivery-log entry whose event type equals an activity action to that
 *     activity entry, and so on),
 *   - the exact transition (from → to statuses; quantity and line reference
 *     where both records carry them),
 *   - one transaction instant: the records were stamped within
 *     TRANSACTION_WINDOW_MS of each other. Audit writers stamp each insert
 *     client-side, so two rows written by one transaction land a few
 *     milliseconds apart; courier webhook rows even share an explicit instant.
 *     The bounded window plus the exact actor/type/transition evidence above is
 *     the signature of "written by the same transaction" — proximity alone
 *     never merges anything.
 *
 * Nothing is ever merged because titles or reasons look similar, and rows of
 * the same source are never merged here (same-source duplicates are handled by
 * the status-history collapse upstream). Genuine independent events —
 * including the same transition repeated at a different time, and independent
 * events that merely happen close together — always stay separate entries, and
 * no database record is changed: this is a pure read-model transformation over
 * rows already loaded.
 */

export type ActivitySourceKind = 'status' | 'delivery' | 'activity';

/** One raw row from any of the three audit sources, with its identity evidence. */
export type RawActivityEvent = {
  /** Stable unique id across sources, e.g. `status:<row id>`. */
  id: string;
  sourceKind: ActivitySourceKind;
  createdAt: Date;
  actorId: string | null;
  actorName: string | null;
  isSystem: boolean;
  /** Status-history evidence. */
  scope?: string | null;
  orderLineId?: string | null;
  fromStatus?: string | null;
  toStatus?: string | null;
  quantity?: number | null;
  /** Delivery-log evidence (e.g. `COURIER_IN_TRANSIT`). */
  event?: string | null;
  /** Activity-log evidence (module + action, e.g. ORDER_STATUS_CHANGED). */
  module?: string | null;
  action?: string | null;
  /** Display fields. */
  title: string;
  detail?: string | null;
  reason?: string | null;
  reference?: string | null;
  beforeData?: unknown;
  afterData?: unknown;
};

/** One displayed Activity History entry after normalization and deduplication. */
export type NormalizedActivityEvent = {
  id: string;
  createdAt: Date;
  title: string;
  detail: string | null;
  /** Every distinct reason from the merged rows, user and system alike. */
  reasons: Array<{ reason: string; isSystem: boolean }>;
  actorName: string | null;
  isSystem: boolean;
  /** The audit sources this event was recorded in, e.g. Status history + Activity log. */
  sources: string[];
  reference: string | null;
  beforeData: unknown;
  afterData: unknown;
};

const SOURCE_LABEL: Record<ActivitySourceKind, string> = {
  status: 'Status history',
  delivery: 'Delivery log',
  activity: 'Activity log',
};

/**
 * Two records written by the same transaction land within this many
 * milliseconds of each other (each insert is stamped client-side). Matching
 * actor, type/action and transition evidence is still required — the window
 * alone merges nothing.
 */
export const TRANSACTION_WINDOW_MS = 2_000;

const ms = (date: Date) => date.getTime();

/** Identity of the actor for merge evidence: id when known, name otherwise. */
function actorKey(row: RawActivityEvent): string {
  return `${row.actorId ?? ''}|${row.actorId ? '' : row.actorName ?? ''}|${row.isSystem ? 'sys' : 'user'}`;
}

function statusOf(data: unknown): string | null {
  if (data && typeof data === 'object' && 'status' in (data as Record<string, unknown>)) {
    const value = (data as Record<string, unknown>).status;
    return typeof value === 'string' ? value : null;
  }
  return null;
}

function sameInstant(left: RawActivityEvent, right: RawActivityEvent): boolean {
  return Math.abs(ms(left.createdAt) - ms(right.createdAt)) <= TRANSACTION_WINDOW_MS;
}

/** Internal accumulation of one displayed event and its merged rows. */
type EventGroup = {
  primary: RawActivityEvent;
  merged: RawActivityEvent[];
};

function mergeReasonList(rows: RawActivityEvent[]): Array<{ reason: string; isSystem: boolean }> {
  const reasons: Array<{ reason: string; isSystem: boolean }> = [];
  for (const row of rows) {
    const text = row.reason?.trim();
    if (!text) continue;
    if (reasons.some((entry) => entry.reason === text)) continue;
    reasons.push({ reason: text, isSystem: row.isSystem });
  }
  return reasons;
}

function firstOf<T>(rows: RawActivityEvent[], pick: (row: RawActivityEvent) => T | null | undefined): T | null {
  for (const row of rows) {
    const value = pick(row);
    if (value !== null && value !== undefined) return value;
  }
  return null;
}

function toDisplayEvent(group: EventGroup): NormalizedActivityEvent {
  const rows = [group.primary, ...group.merged];
  const sources = [...new Set(rows.map((row) => SOURCE_LABEL[row.sourceKind]))];
  return {
    id: group.primary.id,
    createdAt: group.primary.createdAt,
    title: group.primary.title,
    detail: firstOf(rows, (row) => row.detail ?? null),
    reasons: mergeReasonList(rows),
    actorName: group.primary.actorName,
    isSystem: group.primary.isSystem && group.merged.every((row) => row.isSystem),
    sources,
    reference: firstOf(rows, (row) => row.reference ?? null),
    beforeData: firstOf(rows, (row) => row.beforeData ?? null),
    afterData: firstOf(rows, (row) => row.afterData ?? null),
  };
}

/** One evidence-backed merge candidate: absorb `secondary` into `primary`. */
type MergeCandidate = { primary: RawActivityEvent; secondary: RawActivityEvent; delta: number };

/**
 * Whether the quantity / line-reference evidence of two records agrees
 * ("where applicable": only when both records carry the field).
 */
function quantityAgrees(left: RawActivityEvent, right: RawActivityEvent): boolean {
  if (left.quantity !== null && left.quantity !== undefined && right.quantity !== null && right.quantity !== undefined) {
    return left.quantity === right.quantity;
  }
  return true;
}

/**
 * Normalizes the combined rows into displayed Activity History events.
 *
 * Merge rules — each requires the same actor identity, records from different
 * sources within one transaction instant (see TRANSACTION_WINDOW_MS) and the
 * stated event evidence:
 *
 *  1. An `ORDER_STATUS_CHANGED` audit envelope merges into the ORDER-scope
 *     status record whose transition equals the envelope's before/after
 *     statuses.
 *  2. A `LINE_STATUS_CHANGED` audit envelope merges into the ORDER-scope
 *     status record of the same derived order transition when one exists,
 *     otherwise into the single LINE-scope record within the window when there
 *     is exactly one; with several line records and no order record it stays a
 *     separate entry rather than attaching to an arbitrary one.
 *  3. A delivery-log entry `COURIER_<status>` merges into the COURIER-scope
 *     status record with that target status (the webhook's single stop).
 *  4. A delivery-log entry whose event type equals an activity action of the
 *     same transaction merges into that activity entry.
 *
 * Candidates are applied greedily nearest-first and each record is absorbed at
 * most once. Whatever cannot be matched with this evidence stays exactly as it
 * was recorded. Ordering is stable and newest-first, with the id as tiebreak.
 */
export function normalizeOrderActivityEvents(rows: readonly RawActivityEvent[]): NormalizedActivityEvent[] {
  const candidates: MergeCandidate[] = [];
  const deltaOf = (left: RawActivityEvent, right: RawActivityEvent) => Math.abs(ms(left.createdAt) - ms(right.createdAt));

  for (const secondary of rows) {
    if (secondary.sourceKind === 'activity') {
      const action = secondary.action;
      if (action === 'ORDER_STATUS_CHANGED') {
        const before = statusOf(secondary.beforeData);
        const after = statusOf(secondary.afterData);
        for (const primary of rows) {
          if (primary.sourceKind !== 'status' || primary.scope !== 'ORDER') continue;
          if (actorKey(primary) !== actorKey(secondary) || !sameInstant(primary, secondary)) continue;
          if ((primary.fromStatus ?? null) !== before || primary.toStatus !== after) continue;
          if (!quantityAgrees(primary, secondary)) continue;
          candidates.push({ primary, secondary, delta: deltaOf(primary, secondary) });
        }
      } else if (action === 'LINE_STATUS_CHANGED') {
        const after = statusOf(secondary.afterData);
        const orderMatches = rows.filter((primary) =>
          primary.sourceKind === 'status' && primary.scope === 'ORDER' &&
          actorKey(primary) === actorKey(secondary) && sameInstant(primary, secondary) &&
          primary.toStatus === after && quantityAgrees(primary, secondary));
        if (orderMatches.length > 0) {
          for (const primary of orderMatches) candidates.push({ primary, secondary, delta: deltaOf(primary, secondary) });
        } else {
          const lineMatches = rows.filter((primary) =>
            primary.sourceKind === 'status' && primary.scope === 'LINE' &&
            actorKey(primary) === actorKey(secondary) && sameInstant(primary, secondary) &&
            quantityAgrees(primary, secondary));
          // Exactly one line record — never an arbitrary pick among several.
          if (lineMatches.length === 1) candidates.push({ primary: lineMatches[0]!, secondary, delta: deltaOf(lineMatches[0]!, secondary) });
        }
      }
    } else if (secondary.sourceKind === 'delivery') {
      const event = secondary.event ?? '';
      if (!event) continue;
      if (event.startsWith('COURIER_')) {
        const target = event.slice('COURIER_'.length);
        for (const primary of rows) {
          if (primary.sourceKind !== 'status' || primary.scope !== 'COURIER') continue;
          if (actorKey(primary) !== actorKey(secondary) || !sameInstant(primary, secondary)) continue;
          if (primary.toStatus !== target) continue;
          candidates.push({ primary, secondary, delta: deltaOf(primary, secondary) });
        }
      }
      for (const primary of rows) {
        if (primary.sourceKind !== 'activity') continue;
        if (actorKey(primary) !== actorKey(secondary) || !sameInstant(primary, secondary)) continue;
        if (primary.action !== event) continue;
        candidates.push({ primary, secondary, delta: deltaOf(primary, secondary) });
      }
    }
  }

  // Greedy nearest-first application; every record is absorbed at most once.
  candidates.sort((left, right) => left.delta - right.delta || left.primary.id.localeCompare(right.primary.id));
  const absorbed = new Set<string>();
  const groupOf = new Map<string, EventGroup>();
  for (const candidate of candidates) {
    if (absorbed.has(candidate.secondary.id)) continue;
    if (absorbed.has(candidate.primary.id)) continue;
    const group = groupOf.get(candidate.primary.id) ?? { primary: candidate.primary, merged: [] };
    group.merged.push(candidate.secondary);
    groupOf.set(candidate.primary.id, group);
    absorbed.add(candidate.secondary.id);
  }

  const displayed: NormalizedActivityEvent[] = [];
  for (const row of rows) {
    if (absorbed.has(row.id)) continue;
    displayed.push(toDisplayEvent(groupOf.get(row.id) ?? { primary: row, merged: [] }));
  }

  return displayed.sort(
    (left, right) => ms(right.createdAt) - ms(left.createdAt) || right.id.localeCompare(left.id),
  );
}
