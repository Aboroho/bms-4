import 'server-only';
import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import { ForbiddenError, NotFoundError } from '@/lib/errors';

import { validateReadyParcelAllocation, type ReadyParcelAllocation, type ReadyParcelRackStock, type RackPendingSnapshot } from '@/features/inventory/domain/policies/ready-parcel.policy';
import { parseReadyParcelAllocation } from '@/features/inventory/schemas/ready-parcel.schema';
import type { ReadyParcelBatchState, ReadyParcelBatchSummary, ReadyParcelEntryView, ReadyParcelFinalSnapshot, ReadyParcelOrderSnapshot, ReadyParcelWorkflowView } from '@/features/inventory/domain/ready-parcel.types';
import { can, hasStoreAccess } from '@/lib/auth/authorize';
import { type SessionUser } from '@/lib/auth/session';

export async function getReadyParcelPageData(
  user: SessionUser,
  storeId: string,
  selectedBatchId?: string | null,
): Promise<{
  store: { id: string; name: string };
  eligibleOrderCount: number;
  canStart: boolean;
  activeBatch: ReadyParcelBatchSummary | null;
  history: ReadyParcelBatchSummary[];
  workspace: ReadyParcelWorkflowView | null;
}> {
  requireCapability(user, 'inventory.ready_parcel.view');
  assertStoreAccess(user, storeId);
  const store = await prisma.store.findFirst({ where: { id: storeId }, select: { id: true, name: true } });
  if (!store) throw new NotFoundError('Store');

  const [activeBatch, history, eligibleOrderCount] = await Promise.all([
    prisma.readyParcelBatch.findFirst({
      where: { storeId, status: { in: [...UNFINISHED] } },
      orderBy: { createdAt: 'desc' },
      include: { store: { select: { name: true } }, entries: { select: { decision: true } } },
    }),
    prisma.readyParcelBatch.findMany({
      where: { storeId, status: { in: ['COMPLETED', 'DISCARDED'] } },
      orderBy: { createdAt: 'desc' },
      take: 30,
      include: { store: { select: { name: true } }, entries: { select: { decision: true } } },
    }),
    prisma.order.count({
      where: {
        storeId,
        status: 'READY_TO_DISPATCH',
        lines: { some: { status: 'READY_TO_DISPATCH' } },
      },
    }),
  ]);
  const activeSummary = activeBatch ? summary(activeBatch, activeBatch.entries) : null;
  const historySummaries = history.map((batch) => summary(batch, batch.entries));
  const chosenBatchId = selectedBatchId || activeBatch?.id;
  if (!chosenBatchId) {
    return { store, eligibleOrderCount, canStart: !activeBatch && eligibleOrderCount > 0, activeBatch: activeSummary, history: historySummaries, workspace: null };
  }
  const batch = await prisma.readyParcelBatch.findFirst({
    where: { id: chosenBatchId, storeId },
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
    entriesView = makeEntryViews(entries, rackState);
  }
  return {
    store,
    eligibleOrderCount,
    canStart: !activeBatch && eligibleOrderCount > 0,
    activeBatch: activeSummary,
    history: historySummaries,
    workspace: {
      batch: {
        ...batchSummary,
        createdById: batch.createdById,
        snapshot: finalSnapshot,
      },
      entries: entriesView,
      eligibleOrderCount,
      canStart: !activeBatch && eligibleOrderCount > 0,
    },
  };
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

function summary(
  batch: {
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
  },
  entries: Array<{ decision: string }>,
): ReadyParcelBatchSummary {
  const packagedCount = entries.filter((entry) => entry.decision === 'PACKAGED').length;
  const skippedCount = entries.filter((entry) => entry.decision === 'SKIPPED').length;
  const unprocessedCount = entries.filter((entry) => entry.decision === 'UNPROCESSED').length;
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
    totalOrders: entries.length,
    packagedCount,
    skippedCount,
    unprocessedCount,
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

function makeEntryViews(
  entries: ReadyParcelEntryRecord[],
  rackState: RackState,
): ReadyParcelEntryView[] {
  return entries.map((entry) => {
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
    const conflicts = entry.decision === 'SKIPPED' ? [] : validateReadyParcelAllocation({
      allocation: checkAllocation,
      lines: snapshotLines(order),
      rackStocks: rackState.rackStocks,
      packagedAllocations: otherReservations,
      pendingByStockItem: rackState.pendingByStockItem,
    });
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
  });
}
