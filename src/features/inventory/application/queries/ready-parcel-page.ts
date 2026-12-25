import 'server-only';
import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import { ForbiddenError, NotFoundError } from '@/lib/errors';

import { validateReadyParcelAllocation, type ReadyParcelAllocation, type ReadyParcelRackStock, type RackPendingSnapshot } from '@/features/inventory/domain/policies/ready-parcel.policy';
import { readyParcelConflicts, stockItemLabelsFromLines, type ReadyParcelConflict, type ReadyParcelLabelLookup } from '@/features/inventory/domain/ready-parcel-messages';
import { parseReadyParcelAllocation } from '@/features/inventory/schemas/ready-parcel.schema';
import type { ReadyParcelBatchState, ReadyParcelBatchSummary, ReadyParcelDecisionCounts, ReadyParcelEntryView, ReadyParcelFinalSnapshot, ReadyParcelHistoryResult, ReadyParcelOrderSnapshot, ReadyParcelPendingWorkBlocker, ReadyParcelStartReadiness, ReadyParcelWorkflowView } from '@/features/inventory/domain/ready-parcel.types';
import { can, hasStoreAccess } from '@/lib/auth/authorize';
import { type SessionUser } from '@/lib/auth/session';

/**
 * The landing read: everything the Ready Parcel page needs to render its
 * summary — and nothing more. The unfinished batch is read ONCE as scalars
 * plus its decision tallies (one grouped count, not every entry row); no
 * entries, rack state, snapshots or history are loaded. The workspace is
 * fetched later, only when the user explicitly resumes or views a batch
 * (`loadReadyParcelWorkspace`), never as a side effect of opening the page.
 */
export async function getReadyParcelLandingData(
  user: SessionUser,
  storeId: string,
): Promise<{
  store: { id: string; name: string };
  eligibleOrderCount: number;
  canStart: boolean;
  activeBatch: ReadyParcelBatchSummary | null;
  startReadiness: ReadyParcelStartReadiness;
}> {
  requireCapability(user, 'inventory.ready_parcel.view');
  assertStoreAccess(user, storeId);
  const store = await prisma.store.findFirst({ where: { id: storeId }, select: { id: true, name: true } });
  if (!store) throw new NotFoundError('Store');

  const [activeBatch, eligibleOrderCount] = await Promise.all([
    prisma.readyParcelBatch.findFirst({
      where: { storeId, status: { in: [...UNFINISHED] } },
      orderBy: { createdAt: 'desc' },
      include: { store: { select: { name: true } } },
    }),
    prisma.order.count({
      where: {
        storeId,
        status: 'READY_TO_DISPATCH',
        lines: { some: { status: 'READY_TO_DISPATCH' } },
      },
    }),
  ]);

  let activeSummary: ReadyParcelBatchSummary | null = null;
  if (activeBatch) {
    const counts = await decisionCountsForBatch(activeBatch.id);
    activeSummary = summaryWithCounts(activeBatch, counts);
  }

  const canStart = !activeBatch && eligibleOrderCount > 0;
  /*
   * Start readiness is advisory UI: it warns before the user presses Start.
   * The authoritative check re-runs inside the start transaction
   * (`readStartReadiness`), which is the single shared policy path.
   */
  const startReadiness = canStart
    ? await getReadyParcelStartReadiness(user, storeId)
    : emptyStartReadiness();

  return { store, eligibleOrderCount, canStart, activeBatch: activeSummary, startReadiness };
}

/**
 * Loads one batch's full workspace — entries plus live rack state (or the
 * frozen confirmation snapshot for completed batches) — for an explicit
 * Resume/View. Permission-checked and store-validated like every other
 * Ready Parcel read; a batch id from another store is simply not found.
 */
export async function loadReadyParcelWorkspace(
  user: SessionUser,
  storeId: string,
  batchId: string,
): Promise<ReadyParcelWorkflowView> {
  requireCapability(user, 'inventory.ready_parcel.view');
  assertStoreAccess(user, storeId);
  const batch = await prisma.readyParcelBatch.findFirst({
    where: { id: batchId, storeId },
    include: { store: { select: { id: true, name: true } }, entries: { orderBy: { sequence: 'asc' } } },
  });
  if (!batch) throw new NotFoundError('Ready Parcel batch');
  const entries = batch.entries.map(entryRecord);
  const batchSummary = summary(batch, entries);
  const finalSnapshot = batch.status === 'COMPLETED' ? validFinalSnapshot(batch.snapshot) : null;
  let entriesView: ReadyParcelEntryView[];
  if (batch.status === 'COMPLETED') {
    entriesView = entryViewsFromCompleted(entries, finalSnapshot);
  } else {
    const stockItemIds = entries.flatMap((entry) => readOrderSnapshot(entry.orderSnapshot)?.lines.map((line) => line.stockItemId) ?? []);
    const rackState = await loadRackState(prisma, storeId, stockItemIds);
    entriesView = entries.map((entry) => buildEntryView(entry, entries, rackState));
  }
  return {
    batch: {
      ...batchSummary,
      createdById: batch.createdById,
      snapshot: finalSnapshot,
    },
    entries: entriesView,
  };
}

/**
 * Completed and discarded batches for this store. Fetched only when the user
 * opens Batch history, so a normal Ready Parcel page load never reads them.
 * Decision tallies come from one grouped count over the listed batches rather
 * than loading every entry row.
 */
export async function listReadyParcelBatchHistory(
  user: SessionUser,
  storeId: string,
  limit = 30,
): Promise<ReadyParcelHistoryResult> {
  requireCapability(user, 'inventory.ready_parcel.view');
  assertStoreAccess(user, storeId);
  const history = await prisma.readyParcelBatch.findMany({
    where: { storeId, status: { in: ['COMPLETED', 'DISCARDED'] } },
    orderBy: { createdAt: 'desc' },
    take: Math.min(100, Math.max(1, Math.floor(limit))),
    include: { store: { select: { name: true } } },
  });
  if (history.length === 0) return { batches: [] };
  const grouped = await prisma.readyParcelBatchOrder.groupBy({
    by: ['batchId', 'decision'],
    where: { batchId: { in: history.map((batch) => batch.id) } },
    _count: { _all: true },
  });
  const countsByBatch = new Map<string, ReadyParcelDecisionCounts>();
  for (const row of grouped) {
    const counts = countsByBatch.get(row.batchId) ?? { totalOrders: 0, packaged: 0, skipped: 0, unprocessed: 0 };
    counts.totalOrders += row._count._all;
    if (row.decision === 'PACKAGED') counts.packaged += row._count._all;
    else if (row.decision === 'SKIPPED') counts.skipped += row._count._all;
    else counts.unprocessed += row._count._all;
    countsByBatch.set(row.batchId, counts);
  }
  return { batches: history.map((batch) => summaryWithCounts(batch, countsByBatch.get(batch.id) ?? emptyCounts())) };
}

export function emptyCounts(): ReadyParcelDecisionCounts {
  return { totalOrders: 0, packaged: 0, skipped: 0, unprocessed: 0 };
}

/** Tallies decisions over already-loaded entry records (mutations do this in memory). */
export function decisionCounts(entries: Array<{ decision: string }>): ReadyParcelDecisionCounts {
  const counts = emptyCounts();
  counts.totalOrders = entries.length;
  for (const entry of entries) {
    if (entry.decision === 'PACKAGED') counts.packaged += 1;
    else if (entry.decision === 'SKIPPED') counts.skipped += 1;
    else counts.unprocessed += 1;
  }
  return counts;
}

async function decisionCountsForBatch(batchId: string): Promise<ReadyParcelDecisionCounts> {
  const grouped = await prisma.readyParcelBatchOrder.groupBy({
    by: ['decision'],
    where: { batchId },
    _count: { _all: true },
  });
  const counts = emptyCounts();
  for (const row of grouped) {
    counts.totalOrders += row._count._all;
    if (row.decision === 'PACKAGED') counts.packaged += row._count._all;
    else if (row.decision === 'SKIPPED') counts.skipped += row._count._all;
    else counts.unprocessed += row._count._all;
  }
  return counts;
}

export function emptyStartReadiness(): ReadyParcelStartReadiness {
  return { blocked: false, blockers: [], pendingInHref: null, pendingOutHref: null };
}

/** Direct link into Pending Rack Assign, pre-filtered to the affected SKU. */
export function pendingRackWorkHref(storeId: string, task: 'IN' | 'OUT', sku: string): string {
  const query = new URLSearchParams({ store: storeId, task, q: sku });
  return `/inventory/racks/pending?${query.toString()}`;
}

/**
 * Rack work that must be finished before a batch can start.
 *
 * Only pending work belonging to products in this store's *eligible* orders
 * blocks the start. Pending rack work for anything else in the store is
 * irrelevant to these parcels and must not hold the batch up.
 */
export async function getReadyParcelStartReadiness(
  user: SessionUser,
  storeId: string,
  db: Pick<Prisma.TransactionClient, 'order' | 'rackPending'> = prisma,
): Promise<ReadyParcelStartReadiness> {
  requireCapability(user, 'inventory.ready_parcel.view');
  assertStoreAccess(user, storeId);
  return readStartReadiness(db, storeId);
}

/**
 * Shared by the page read and by the batch-start transaction, so the warning
 * shown before starting and the validation enforced inside the transaction
 * cannot disagree. Runs against whichever client it is handed, so the
 * transaction re-reads live pending work instead of trusting the page.
 */
export async function readStartReadiness(
  db: Pick<Prisma.TransactionClient, 'order' | 'rackPending'>,
  storeId: string,
): Promise<ReadyParcelStartReadiness> {
  const orders = await db.order.findMany({
    where: {
      storeId,
      status: 'READY_TO_DISPATCH',
      lines: { some: { status: 'READY_TO_DISPATCH' } },
    },
    select: {
      lines: {
        where: { status: 'READY_TO_DISPATCH' },
        select: {
          stockItemId: true,
          productTitle: true,
          variantLabel: true,
          sku: true,
          productType: true,
          stockItem: { select: { productId: true } },
        },
      },
    },
  });
  const labels: ReadyParcelLabelLookup = new Map();
  const productIdByStockItem = new Map<string, string>();
  for (const order of orders) {
    for (const line of order.lines) {
      if (!labels.has(line.stockItemId)) {
        labels.set(line.stockItemId, {
          productName: line.variantLabel ? `${line.productTitle} · ${line.variantLabel}` : line.productTitle,
          sku: line.sku,
        });
        productIdByStockItem.set(line.stockItemId, line.stockItem.productId);
      }
    }
  }
  if (labels.size === 0) return emptyStartReadiness();

  const pendingRows = await db.rackPending.findMany({
    where: {
      storeId,
      stockItemId: { in: [...labels.keys()] },
      OR: [{ pendingIn: { gt: 0 } }, { pendingOut: { gt: 0 } }],
    },
    select: { stockItemId: true, pendingIn: true, pendingOut: true },
  });
  if (pendingRows.length === 0) return emptyStartReadiness();

  const blockers: ReadyParcelPendingWorkBlocker[] = pendingRows
    .map((row) => {
      const label = labels.get(row.stockItemId)!;
      return {
        stockItemId: row.stockItemId,
        productId: productIdByStockItem.get(row.stockItemId) ?? '',
        productName: label.productName,
        sku: label.sku,
        variantLabel: null,
        pendingIn: row.pendingIn,
        pendingOut: row.pendingOut,
      };
    })
    .sort((left, right) => left.productName.localeCompare(right.productName) || left.sku.localeCompare(right.sku));

  const firstIn = blockers.find((blocker) => blocker.pendingIn > 0);
  const firstOut = blockers.find((blocker) => blocker.pendingOut > 0);
  return {
    blocked: blockers.length > 0,
    blockers,
    pendingInHref: firstIn ? pendingRackWorkHref(storeId, 'IN', firstIn.sku) : null,
    pendingOutHref: firstOut ? pendingRackWorkHref(storeId, 'OUT', firstOut.sku) : null,
  };
}

/** The staff-facing refusal raised when required rack work is still pending. */
export function pendingWorkBlockedMessage(readiness: ReadyParcelStartReadiness): string {
  const names = readiness.blockers.map((blocker) => `${blocker.productName} (${blocker.sku})`);
  const unique = [...new Set(names)];
  const listed = unique.slice(0, 3).join(', ');
  const rest = unique.length - Math.min(3, unique.length);
  return `Finish the pending rack work for ${listed}${rest > 0 ? ` and ${rest} more` : ''} before starting a batch.`;
}

export const UNFINISHED = ['IN_PROGRESS', 'PAUSED'] as const;

export const READY_ORDER_INCLUDE = {
  lines: {
    where: { status: 'READY_TO_DISPATCH' },
    orderBy: [{ position: 'asc' }, { id: 'asc' }],
    select: {
      id: true,
      stockItemId: true,
      position: true,
      productTitle: true,
      variantLabel: true,
      sku: true,
      imageUrl: true,
      productType: true,
      quantity: true,
      status: true,
      unitPrice: true,
      lineTotal: true,
    },
  },
} satisfies Prisma.OrderInclude;

export type ReadyParcelOrderRecord = Prisma.OrderGetPayload<{ include: typeof READY_ORDER_INCLUDE }>;

export type RackState = { rackStocks: ReadyParcelRackStock[]; pendingByStockItem: Map<string, RackPendingSnapshot> };

export type ReadyParcelEntryRecord = {
  id: string;
  orderId: string;
  sequence: number;
  decision: 'UNPROCESSED' | 'PACKAGED' | 'SKIPPED';
  version: number;
  orderSnapshot: Prisma.JsonValue;
  savedAllocation: Prisma.JsonValue | null;
  suggestion: Prisma.JsonValue;
  movementIds: Prisma.JsonValue | null;
  rackMutations: Prisma.JsonValue | null;
};

export function requireCapability(user: SessionUser, permission: string): void {
  if (!user.isSuperAdmin && !can(user, permission as never)) {
    throw new ForbiddenError(`You need the "${permission}" permission for this Ready Parcel action.`);
  }
}

export function assertStoreAccess(user: SessionUser, storeId: string): void {
  if (!hasStoreAccess(user, storeId)) throw new ForbiddenError('You do not have access to the selected store.');
}

export function orderSnapshot(order: ReadyParcelOrderRecord): ReadyParcelOrderSnapshot {
  return {
    id: order.id,
    code: order.code,
    storeId: order.storeId,
    status: order.status,
    version: order.version,
    orderDate: order.orderDate.toISOString(),
    createdAt: order.createdAt.toISOString(),
    updatedAt: order.updatedAt.toISOString(),
    channel: order.channel,
    customerName: order.customerName,
    customerPhone: order.customerPhone,
    deliveryAddress: order.deliveryAddress,
    deliveryDistrict: order.deliveryDistrict,
    deliveryUpazila: order.deliveryUpazila,
    deliveryNote: order.deliveryNote,
    deliveryCharge: order.deliveryCharge.toString(),
    lines: order.lines.map((line) => ({
      id: line.id,
      stockItemId: line.stockItemId,
      position: line.position,
      productTitle: line.productTitle,
      variantLabel: line.variantLabel,
      sku: line.sku,
      imageUrl: line.imageUrl,
      productType: line.productType,
      quantity: line.quantity,
      status: line.status,
      unitPrice: line.unitPrice.toString(),
      lineTotal: line.lineTotal.toString(),
    })),
  };
}

export function readOrderSnapshot(value: Prisma.JsonValue): ReadyParcelOrderSnapshot | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const snapshot = value as unknown as ReadyParcelOrderSnapshot;
  if (typeof snapshot.id !== 'string' || typeof snapshot.code !== 'string' || !Array.isArray(snapshot.lines)) return null;
  return snapshot;
}

export async function loadRackState(
  db: Pick<Prisma.TransactionClient, 'inventoryRack' | 'rackPending'>,
  storeId: string,
  stockItemIds: string[],
): Promise<RackState> {
  if (stockItemIds.length === 0) return { rackStocks: [], pendingByStockItem: new Map() };
  const uniqueIds = [...new Set(stockItemIds)].sort();
  const racks = await db.inventoryRack.findMany({
    where: { storeId },
    orderBy: [{ number: 'asc' }, { id: 'asc' }],
    select: {
      id: true,
      number: true,
      stockRows: {
        where: { stockItemId: { in: uniqueIds } },
        select: { stockItemId: true, quantity: true, version: true },
      },
    },
  });
  const rackStocks: ReadyParcelRackStock[] = racks.flatMap((rack) => rack.stockRows.map((stock) => ({
    rackId: rack.id,
    rackNumber: rack.number,
    stockItemId: stock.stockItemId,
    quantity: stock.quantity,
    version: stock.version,
  })));
  const pendingRows = await db.rackPending.findMany({
    where: { storeId, stockItemId: { in: uniqueIds } },
    select: { stockItemId: true, pendingIn: true, pendingOut: true },
  });
  const pendingByStockItem = new Map<string, RackPendingSnapshot>(pendingRows.map((row) => [row.stockItemId, {
    pendingIn: row.pendingIn,
    pendingOut: row.pendingOut,
  }]));
  return { rackStocks, pendingByStockItem };
}

export function snapshotLines(order: ReadyParcelOrderSnapshot) {
  return order.lines.map((line) => ({ lineId: line.id, stockItemId: line.stockItemId, quantity: line.quantity }));
}

function emptyAllocation(): ReadyParcelAllocation {
  return { policyVersion: 'lowest-quantity-v1', variants: [], lines: [] };
}

export function allocationFrom(value: Prisma.JsonValue | null): ReadyParcelAllocation | null {
  return parseReadyParcelAllocation(value);
}

export function entryRecord(row: {
  id: string;
  orderId: string;
  sequence: number;
  decision: 'UNPROCESSED' | 'PACKAGED' | 'SKIPPED';
  version: number;
  orderSnapshot: Prisma.JsonValue;
  savedAllocation: Prisma.JsonValue | null;
  suggestion: Prisma.JsonValue;
  movementIds: Prisma.JsonValue | null;
  rackMutations: Prisma.JsonValue | null;
}): ReadyParcelEntryRecord {
  return row;
}

export function packagedAllocations(entries: ReadyParcelEntryRecord[], exceptEntryId?: string): ReadyParcelAllocation[] {
  return entries
    .filter((entry) => entry.decision === 'PACKAGED' && entry.id !== exceptEntryId)
    .map((entry) => allocationFrom(entry.savedAllocation))
    .filter((allocation): allocation is ReadyParcelAllocation => Boolean(allocation));
}

type BatchSummarySource = {
  id: string;
  storeId: string;
  status: string;
  createdByName: string;
  discardedByName: string | null;
  createdAt: Date;
  completedAt: Date | null;
  currentSequence: number;
  version: number;
  store: { name: string };
};

function summary(batch: BatchSummarySource, entries: Array<{ decision: string }>): ReadyParcelBatchSummary {
  return summaryWithCounts(batch, decisionCounts(entries));
}

function summaryWithCounts(batch: BatchSummarySource, counts: ReadyParcelDecisionCounts): ReadyParcelBatchSummary {
  return {
    id: batch.id,
    storeId: batch.storeId,
    storeName: batch.store.name,
    status: batch.status as ReadyParcelBatchState,
    creatorName: batch.createdByName,
    discardedByName: batch.discardedByName,
    createdAt: batch.createdAt.toISOString(),
    completedAt: batch.completedAt?.toISOString() ?? null,
    currentSequence: batch.currentSequence,
    totalOrders: counts.totalOrders,
    packagedCount: counts.packaged,
    skippedCount: counts.skipped,
    unprocessedCount: counts.unprocessed,
    version: batch.version,
  };
}

function validFinalSnapshot(value: Prisma.JsonValue | null): ReadyParcelFinalSnapshot | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const snapshot = value as unknown as ReadyParcelFinalSnapshot;
  if (snapshot.snapshotVersion !== 1 || !Array.isArray(snapshot.orders)) return null;
  return snapshot;
}

function entryViewsFromCompleted(
  entries: ReadyParcelEntryRecord[],
  snapshot: ReadyParcelFinalSnapshot | null,
): ReadyParcelEntryView[] {
  if (!snapshot) return [];
  const entryBySequence = new Map(entries.map((entry) => [entry.sequence, entry]));
  return snapshot.orders.map((item) => {
    const entry = entryBySequence.get(item.sequence);
    const allocation = item.allocation;
    return {
      id: entry?.id ?? `snapshot-${item.sequence}`,
      sequence: item.sequence,
      decision: item.decision,
      version: entry?.version ?? 0,
      order: item.order,
      savedAllocation: allocation,
      suggestion: allocation ?? emptyAllocation(),
      conflicts: [],
    };
  });
}

/**
 * Builds the client view of one entry against a rack-state snapshot and the
 * batch's other (packaged) reservations. Shared by the workspace loader and
 * by parcel mutations, which recompute the views they return inside their
 * transaction from the rack state they already loaded — so a mutation never
 * needs a follow-up read to describe what it changed.
 */
export function buildEntryView(
  entry: ReadyParcelEntryRecord,
  entries: ReadyParcelEntryRecord[],
  rackState: RackState,
): ReadyParcelEntryView {
  const order = readOrderSnapshot(entry.orderSnapshot) ?? {
    id: entry.orderId,
    code: entry.orderId,
    storeId: '',
    status: 'READY_TO_DISPATCH',
    version: 0,
    orderDate: '',
    createdAt: '',
    updatedAt: '',
    channel: '',
    customerName: 'Order details unavailable',
    customerPhone: null,
    deliveryAddress: null,
    deliveryDistrict: null,
    deliveryUpazila: null,
    deliveryNote: null,
    deliveryCharge: '0',
    lines: [],
  };
  const savedAllocation = allocationFrom(entry.savedAllocation);
  const suggestion = allocationFrom(entry.suggestion) ?? emptyAllocation();
  const checkAllocation = savedAllocation ?? suggestion;
  const otherReservations = packagedAllocations(entries, entry.id);
  /*
   * The frozen order snapshot already carries each line's product title and
   * SKU, so conflicts can be written in terms staff recognise without an
   * extra query — and without ever exposing a stock-item ID.
   */
  const labels = stockItemLabelsFromLines(order.lines);
  const conflicts: ReadyParcelConflict[] = entry.decision === 'SKIPPED' ? [] : readyParcelConflicts(validateReadyParcelAllocation({
    allocation: checkAllocation,
    lines: snapshotLines(order),
    rackStocks: rackState.rackStocks,
    packagedAllocations: otherReservations,
    pendingByStockItem: rackState.pendingByStockItem,
  }), labels);
  return {
    id: entry.id,
    sequence: entry.sequence,
    decision: entry.decision,
    version: entry.version,
    order,
    savedAllocation,
    suggestion,
    conflicts,
  };
}
