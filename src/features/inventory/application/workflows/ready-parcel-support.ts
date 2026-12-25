import 'server-only';

import { type Tx } from '@/lib/db';
import { Prisma } from '@prisma/client';
import { ConflictError, NotFoundError, VersionConflictError } from '@/lib/errors';
import { logger } from '@/lib/logging';
import { suggestReadyParcelAllocation, type ReadyParcelAllocation } from '@/features/inventory/domain/policies/ready-parcel.policy';
import { INSUFFICIENT_RACK_STOCK_MESSAGE, formatSkuLabel, stockItemLabelsFromLines, type ReadyParcelLabelLookup } from '@/features/inventory/domain/ready-parcel-messages';
import type { ReadyParcelOrderSnapshot } from '@/features/inventory/domain/ready-parcel.types';
import { READY_ORDER_INCLUDE, RackState, ReadyParcelEntryRecord, ReadyParcelOrderRecord, loadRackState, orderSnapshot, packagedAllocations, readOrderSnapshot, snapshotLines } from '../queries/ready-parcel-page';
import { type SessionUser } from '@/lib/auth/session';

export const READY_PARCEL_SCOPE = 'inventory.ready-parcel';
export function stableValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stableValue);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).sort(([left], [right]) => left.localeCompare(right)).map(([key, child]) => [key, stableValue(child)]));
  }
  return value;
}

export function snapshotsEqual(left: unknown, right: unknown): boolean {
  return JSON.stringify(stableValue(left)) === JSON.stringify(stableValue(right));
}

export async function findReadyOrder(tx: Tx, orderId: string): Promise<ReadyParcelOrderRecord> {
  const order = await tx.order.findUnique({ where: { id: orderId }, include: READY_ORDER_INCLUDE });
  if (!order) throw new NotFoundError('Order');
  return order;
}

/**
 * The live-vs-frozen check every parcel mutation runs inside its transaction:
 * the order must still be in this store, still ready to dispatch, not already
 * racked out or packaged, and byte-identical to the frozen snapshot. Pure
 * over an already-loaded order row, so batch confirmation can apply it to a
 * whole set of orders read with one query.
 */
export function assertLiveOrderMatchesSnapshot(
  order: ReadyParcelOrderRecord,
  storeId: string,
  frozenSnapshot: ReadyParcelOrderSnapshot,
): void {
  if (
    order.storeId !== storeId || order.status !== 'READY_TO_DISPATCH' || order.readyParcelRackOutBatchId ||
    order.packagedAt || !snapshotsEqual(orderSnapshot(order), frozenSnapshot)
  ) {
    throw new ConflictError(`Order ${frozenSnapshot.code} changed after this batch started. Its saved parcel cannot be applied; resume or discard the batch.`);
  }
}

export async function assertOrderSnapshotStillReady(
  tx: Tx,
  orderId: string,
  storeId: string,
  frozenSnapshot: ReadyParcelOrderSnapshot,
): Promise<ReadyParcelOrderRecord> {
  const order = await findReadyOrder(tx, orderId);
  assertLiveOrderMatchesSnapshot(order, storeId, frozenSnapshot);
  return order;
}

/**
 * Rack shortfalls written for staff: product name and SKU, no stock-item IDs,
 * no "Required: x | Available in racks: y" diagnostics. The measured numbers
 * are kept in the server log for support.
 */
export function rackShortages(
  order: ReadyParcelOrderSnapshot,
  rackState: RackState,
  packaged: ReadyParcelAllocation[],
): string[] {
  const labels = stockItemLabelsFromLines(order.lines);
  const availability = suggestReadyParcelAllocation({
    lines: snapshotLines(order),
    rackStocks: rackState.rackStocks,
    packagedAllocations: packaged,
    pendingByStockItem: rackState.pendingByStockItem,
  });
  const messages: string[] = [];
  const seen = new Set<string>();
  for (const variant of availability.variants) {
    if (variant.shortfall <= 0) continue;
    logger.warn('Ready Parcel rack shortage', {
      orderCode: order.code,
      stockItemId: variant.stockItemId,
      requested: variant.requested,
      planned: variant.planned,
      shortfall: variant.shortfall,
    });
    const label = formatSkuLabel(labels.get(variant.stockItemId));
    const message = label
      ? `Not enough stock is available in the selected racks for ${label}.`
      : INSUFFICIENT_RACK_STOCK_MESSAGE;
    if (seen.has(message)) continue;
    seen.add(message);
    messages.push(message);
  }
  return messages;
}

/** Product name and SKU for a stock item, taken from a frozen order snapshot. */
export function labelForOrder(order: ReadyParcelOrderSnapshot): ReadyParcelLabelLookup {
  return stockItemLabelsFromLines(order.lines);
}

export type RefreshedSuggestions = {
  /** Entry records with refreshed suggestions/version applied in memory. */
  entries: ReadyParcelEntryRecord[];
  /** IDs whose suggestion actually changed (and were therefore written). */
  changedIds: string[];
  /** The rack-state snapshot the suggestions were computed from. */
  rackState: RackState;
};

/**
 * Recomputes suggestions for every unfrozen parcel from one rack-state read.
 *
 * Suggestions are calculated in memory first; entries whose suggestion is
 * unchanged are not written and keep their version (their frozen suggestion
 * was already correct, and bumping their version would only manufacture
 * conflicts for other operators). Changed entries are written with ONE
 * parameterized bulk UPDATE guarded per row by the version that was read —
 * rows are already locked FOR UPDATE by `lockEntries`, so the guard is a
 * consistency assertion, not the locking mechanism. Packaged parcels keep
 * their frozen allocation untouched.
 *
 * Callers that already loaded rack state in the same transaction (the
 * packaging decision) pass it in instead of paying for a second read.
 */
export async function refreshUnfrozenSuggestions(
  tx: Tx,
  storeId: string,
  entries: ReadyParcelEntryRecord[],
  rackState?: RackState,
): Promise<RefreshedSuggestions> {
  const state = rackState ?? await loadRackState(
    tx,
    storeId,
    entries.flatMap((entry) => readOrderSnapshot(entry.orderSnapshot)?.lines.map((line) => line.stockItemId) ?? []),
  );
  const reserved = packagedAllocations(entries);
  const refreshed: ReadyParcelEntryRecord[] = [];
  const changed: Array<{ id: string; expectedVersion: number; suggestion: ReadyParcelAllocation }> = [];
  for (const entry of entries) {
    const order = readOrderSnapshot(entry.orderSnapshot);
    if (!order || entry.decision === 'PACKAGED') {
      refreshed.push(entry);
      continue;
    }
    const suggestion = suggestReadyParcelAllocation({
      lines: snapshotLines(order),
      rackStocks: state.rackStocks,
      packagedAllocations: reserved,
      pendingByStockItem: state.pendingByStockItem,
    });
    if (snapshotsEqual(entry.suggestion, suggestion)) {
      refreshed.push(entry);
      continue;
    }
    changed.push({ id: entry.id, expectedVersion: entry.version, suggestion });
    refreshed.push({ ...entry, suggestion: suggestion as unknown as Prisma.JsonValue, version: entry.version + 1 });
  }
  if (changed.length > 0) {
    const values = Prisma.join(
      changed.map((row) => Prisma.sql`(${row.id}::text, ${JSON.stringify(row.suggestion)}::jsonb, ${row.expectedVersion}::int)`),
      ', ',
    );
    const updated = await tx.$executeRaw`
      UPDATE "ReadyParcelBatchOrder" AS entry
      SET "suggestion" = v.suggestion, "version" = entry."version" + 1, "updatedAt" = NOW()
      FROM (VALUES ${values}) AS v(id, suggestion, version)
      WHERE entry."id" = v.id AND entry."version" = v.version
    `;
    if (updated !== changed.length) throw new VersionConflictError('Ready Parcel parcel');
  }
  return { entries: refreshed, changedIds: changed.map((row) => row.id), rackState: state };
}

export async function createEvent(
  tx: Tx,
  input: {
    batchId: string;
    eventType: string;
    user: SessionUser;
    sequence?: number | null;
    fromDecision?: string | null;
    toDecision?: string | null;
    detail?: unknown;
  },
): Promise<void> {
  await tx.readyParcelBatchEvent.create({
    data: {
      batchId: input.batchId,
      eventType: input.eventType,
      sequence: input.sequence ?? null,
      fromDecision: input.fromDecision ?? null,
      toDecision: input.toDecision ?? null,
      actorId: input.user.id,
      actorName: input.user.name,
      ...(input.detail === undefined ? {} : { detail: input.detail as Prisma.InputJsonValue }),
    },
  });
}
