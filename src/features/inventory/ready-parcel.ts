import 'server-only';

import { Prisma } from '@prisma/client';
import { prisma, type Tx } from '@/lib/db';
import { withTransaction } from '@/lib/db-utils';
import { ConflictError, DomainError, ForbiddenError, NotFoundError, ValidationError, VersionConflictError } from '@/lib/errors';
import { reserveIdempotencyKey } from '@/lib/idempotency';
import { recordActivity } from '@/lib/activity';
import { canAccessStore, type SessionUser } from '@/lib/auth/session';
import { applyRackOutPlanInTransaction } from '@/features/inventory/racks';
import { applyMovements } from '@/features/inventory/service';
import type { MovementInput } from '@/features/inventory/types';
import { movementForLineTransition } from '@/features/orders/line-service';
import {
  rackStockKey,
  suggestReadyParcelAllocation,
  validateReadyParcelAllocation,
  type ReadyParcelAllocation,
  type ReadyParcelRackStock,
  type RackPendingSnapshot,
} from '@/features/inventory/ready-parcel-policy';
import { parseReadyParcelAllocation } from '@/features/inventory/ready-parcel-schemas';
import type {
  ReadyParcelBatchState,
  ReadyParcelBatchSummary,
  ReadyParcelCompletedOrderSnapshot,
  ReadyParcelEntryView,
  ReadyParcelFinalSnapshot,
  ReadyParcelOrderSnapshot,
  ReadyParcelWorkflowView,
} from '@/features/inventory/ready-parcel-types';

const READY_PARCEL_SCOPE = 'inventory.ready-parcel';
const UNFINISHED = ['IN_PROGRESS', 'PAUSED'] as const;
const READY_ORDER_INCLUDE = {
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

type ReadyParcelOrderRecord = Prisma.OrderGetPayload<{ include: typeof READY_ORDER_INCLUDE }>;
type RackState = { rackStocks: ReadyParcelRackStock[]; pendingByStockItem: Map<string, RackPendingSnapshot> };
type ReadyParcelEntryRecord = {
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

function requireCapability(user: SessionUser, permission: string): void {
  if (!user.isAdministrator && !user.permissions.has(permission as never)) {
    throw new ForbiddenError(`You need the "${permission}" permission for this Ready Parcel action.`);
  }
}

function assertStoreAccess(user: SessionUser, storeId: string): void {
  if (!canAccessStore(user, storeId)) throw new ForbiddenError('You do not have access to the selected store.');
}

async function lockStore(tx: Tx, user: SessionUser, storeId: string): Promise<{ id: string; name: string }> {
  const rows = await tx.$queryRaw<Array<{ id: string; name: string; isActive: boolean }>>`
    SELECT "id", "name", "isActive" FROM "Store" WHERE "id" = ${storeId} FOR UPDATE
  `;
  const store = rows[0];
  if (!store) throw new NotFoundError('Store');
  assertStoreAccess(user, storeId);
  if (!store.isActive) throw new DomainError('The selected store is inactive.', 'INACTIVE_STORE');
  return { id: store.id, name: store.name };
}

async function lockBatch(tx: Tx, input: { batchId: string; storeId: string; expectedBatchVersion: number }) {
  const rows = await tx.$queryRaw<Array<{
    id: string;
    storeId: string;
    status: string;
    version: number;
    currentSequence: number;
    createdById: string;
    createdByName: string;
    createdAt: Date;
  }>>`
    SELECT "id", "storeId", "status", "version", "currentSequence", "createdById", "createdByName", "createdAt"
    FROM "ReadyParcelBatch" WHERE "id" = ${input.batchId} AND "storeId" = ${input.storeId}
    FOR UPDATE
  `;
  const row = rows[0];
  if (!row) throw new NotFoundError('Ready Parcel batch');
  if (row.version !== input.expectedBatchVersion) throw new VersionConflictError('Ready Parcel batch');
  return row;
}

async function lockEntries(tx: Tx, batchId: string): Promise<void> {
  await tx.$queryRaw<Array<{ id: string }>>`
    SELECT "id" FROM "ReadyParcelBatchOrder" WHERE "batchId" = ${batchId}
    ORDER BY "sequence" FOR UPDATE
  `;
}

async function lockOrders(tx: Tx, orderIds: string[]): Promise<void> {
  if (orderIds.length === 0) return;
  await tx.$queryRaw<Array<{ id: string }>>`
    SELECT "id" FROM "Order" WHERE "id" IN (${Prisma.join([...orderIds].sort())})
    ORDER BY "id" FOR UPDATE
  `;
}

function orderSnapshot(order: ReadyParcelOrderRecord): ReadyParcelOrderSnapshot {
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

function readOrderSnapshot(value: Prisma.JsonValue): ReadyParcelOrderSnapshot | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const snapshot = value as unknown as ReadyParcelOrderSnapshot;
  if (typeof snapshot.id !== 'string' || typeof snapshot.code !== 'string' || !Array.isArray(snapshot.lines)) return null;
  return snapshot;
}

function stableValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stableValue);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).sort(([left], [right]) => left.localeCompare(right)).map(([key, child]) => [key, stableValue(child)]));
  }
  return value;
}

function snapshotsEqual(left: unknown, right: unknown): boolean {
  return JSON.stringify(stableValue(left)) === JSON.stringify(stableValue(right));
}

async function findReadyOrder(tx: Tx, orderId: string): Promise<ReadyParcelOrderRecord> {
  const order = await tx.order.findUnique({ where: { id: orderId }, include: READY_ORDER_INCLUDE });
  if (!order) throw new NotFoundError('Order');
  return order;
}

async function assertOrderSnapshotStillReady(
  tx: Tx,
  orderId: string,
  storeId: string,
  frozenSnapshot: ReadyParcelOrderSnapshot,
): Promise<ReadyParcelOrderRecord> {
  const order = await findReadyOrder(tx, orderId);
  if (
    order.storeId !== storeId || order.status !== 'READY_TO_DISPATCH' || order.readyParcelRackOutBatchId ||
    order.packagedAt || !snapshotsEqual(orderSnapshot(order), frozenSnapshot)
  ) {
    throw new ConflictError(`Order ${frozenSnapshot.code} changed after this batch started. Its saved parcel cannot be applied; resume or discard the batch.`);
  }
  return order;
}

async function loadRackState(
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

function snapshotLines(order: ReadyParcelOrderSnapshot) {
  return order.lines.map((line) => ({ lineId: line.id, stockItemId: line.stockItemId, quantity: line.quantity }));
}

function emptyAllocation(): ReadyParcelAllocation {
  return { policyVersion: 'lowest-quantity-v1', variants: [], lines: [] };
}

function allocationFrom(value: Prisma.JsonValue | null): ReadyParcelAllocation | null {
  return parseReadyParcelAllocation(value);
}

function entryRecord(row: {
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

function packagedAllocations(entries: ReadyParcelEntryRecord[], exceptEntryId?: string): ReadyParcelAllocation[] {
  return entries
    .filter((entry) => entry.decision === 'PACKAGED' && entry.id !== exceptEntryId)
    .map((entry) => allocationFrom(entry.savedAllocation))
    .filter((allocation): allocation is ReadyParcelAllocation => Boolean(allocation));
}

async function refreshUnfrozenSuggestions(
  tx: Tx,
  storeId: string,
  entries: ReadyParcelEntryRecord[],
): Promise<ReadyParcelEntryRecord[]> {
  const stockItemIds = entries.flatMap((entry) => readOrderSnapshot(entry.orderSnapshot)?.lines.map((line) => line.stockItemId) ?? []);
  const rackState = await loadRackState(tx, storeId, stockItemIds);
  const reserved = packagedAllocations(entries);
  const refreshed: ReadyParcelEntryRecord[] = [];
  for (const entry of entries) {
    const order = readOrderSnapshot(entry.orderSnapshot);
    if (!order || entry.decision === 'PACKAGED') {
      refreshed.push(entry);
      continue;
    }
    const suggestion = suggestReadyParcelAllocation({
      lines: snapshotLines(order),
      rackStocks: rackState.rackStocks,
      packagedAllocations: reserved,
      pendingByStockItem: rackState.pendingByStockItem,
    });
    await tx.readyParcelBatchOrder.update({
      where: { id: entry.id },
      data: { suggestion: suggestion as unknown as Prisma.InputJsonValue, version: { increment: 1 } },
    });
    refreshed.push({ ...entry, suggestion: suggestion as unknown as Prisma.JsonValue, version: entry.version + 1 });
  }
  return refreshed;
}

async function createEvent(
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

export async function startReadyParcelBatch(
  user: SessionUser,
  input: { storeId: string; idempotencyKey: string },
): Promise<{ batchId: string; totalOrders: number }> {
  requireCapability(user, 'inventory.ready_parcel.start');
  assertStoreAccess(user, input.storeId);
  if (!input.idempotencyKey) throw new ValidationError('A request idempotency key is required.');
  return withTransaction(async (tx) => {
    await reserveIdempotencyKey(tx, input.idempotencyKey, `${READY_PARCEL_SCOPE}.start`);
    const store = await lockStore(tx, user, input.storeId);
    const active = await tx.readyParcelBatch.findFirst({
      where: { storeId: input.storeId, status: { in: [...UNFINISHED] } },
      select: { id: true },
    });
    if (active) throw new ConflictError('This store already has an unfinished Ready Parcel batch. Resume or discard it before starting another.');

    const orderIds = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT o."id"
      FROM "Order" AS o
      WHERE o."storeId" = ${input.storeId}
        AND o."status" = 'READY_TO_DISPATCH'::"OrderStatus"
        AND EXISTS (
          SELECT 1 FROM "OrderLine" AS line
          WHERE line."orderId" = o."id" AND line."status" = 'READY_TO_DISPATCH'::"OrderLineStatus"
        )
      ORDER BY o."createdAt" ASC, o."orderDate" ASC, o."id" ASC
      FOR UPDATE OF o
    `;
    if (orderIds.length === 0) throw new DomainError('There are no eligible Ready-to-dispatch orders in this store.', 'NO_READY_ORDERS');
    const lockedIds = orderIds.map((row) => row.id);
    const orders = await tx.order.findMany({
      where: { id: { in: lockedIds } },
      include: READY_ORDER_INCLUDE,
      orderBy: [{ createdAt: 'asc' }, { orderDate: 'asc' }, { id: 'asc' }],
    });
    const stableOrderIds = new Set(lockedIds);
    if (orders.length !== lockedIds.length || orders.some((order) => !stableOrderIds.has(order.id))) {
      throw new ConflictError('Eligible orders changed while the batch was being created. Retry the start action.');
    }
    const rackState = await loadRackState(tx, input.storeId, orders.flatMap((order) => order.lines.map((line) => line.stockItemId)));
    const batch = await tx.readyParcelBatch.create({
      data: {
        storeId: input.storeId,
        status: 'IN_PROGRESS',
        currentSequence: 1,
        createdById: user.id,
        createdByName: user.name,
      },
      select: { id: true, version: true },
    });
    const entries = orders.map((order, index) => {
      const frozenOrder = orderSnapshot(order);
      const suggestion = suggestReadyParcelAllocation({
        lines: snapshotLines(frozenOrder),
        rackStocks: rackState.rackStocks,
        packagedAllocations: [],
        pendingByStockItem: rackState.pendingByStockItem,
      });
      return {
        batchId: batch.id,
        orderId: order.id,
        sequence: index + 1,
        decision: 'UNPROCESSED' as const,
        orderSnapshot: frozenOrder as unknown as Prisma.InputJsonValue,
        suggestion: suggestion as unknown as Prisma.InputJsonValue,
      };
    });
    await tx.readyParcelBatchOrder.createMany({ data: entries });
    await createEvent(tx, {
      batchId: batch.id,
      eventType: 'BATCH_STARTED',
      user,
      detail: { storeId: store.id, totalOrders: entries.length, orderIds: lockedIds },
    });
    await recordActivity(tx, user, {
      module: 'inventory.ready-parcel',
      action: 'READY_PARCEL_BATCH_STARTED',
      entityType: 'ReadyParcelBatch',
      entityId: batch.id,
      entityRef: `${entries.length} order(s)`,
      storeId: input.storeId,
      afterData: { totalOrders: entries.length },
    });
    return { batchId: batch.id, totalOrders: entries.length };
  });
}

export async function setReadyParcelDecision(
  user: SessionUser,
  input: {
    storeId: string;
    batchId: string;
    expectedBatchVersion: number;
    entryId: string;
    expectedEntryVersion: number;
    decision: 'PACKAGED' | 'UNPROCESSED';
    idempotencyKey: string;
  },
): Promise<void> {
  requireCapability(user, 'inventory.ready_parcel.update');
  assertStoreAccess(user, input.storeId);
  return withTransaction(async (tx) => {
    await reserveIdempotencyKey(tx, input.idempotencyKey, `${READY_PARCEL_SCOPE}.decision`);
    await lockStore(tx, user, input.storeId);
    const batch = await lockBatch(tx, input);
    if (batch.status !== 'IN_PROGRESS') throw new ConflictError('Resume the batch before changing parcel decisions.');
    await lockEntries(tx, input.batchId);
    const entries = (await tx.readyParcelBatchOrder.findMany({ where: { batchId: input.batchId }, orderBy: { sequence: 'asc' } })).map(entryRecord);
    const entry = entries.find((row) => row.id === input.entryId);
    if (!entry) throw new NotFoundError('Parcel in Ready Parcel batch');
    if (entry.sequence !== batch.currentSequence) throw new ConflictError('Navigate to this parcel before changing its decision.');
    if (entry.version !== input.expectedEntryVersion) throw new VersionConflictError('Ready Parcel parcel');
    if (entry.decision === input.decision) throw new ConflictError('This parcel already has that saved decision. Refresh the batch.');
    if (input.decision === 'PACKAGED' && entry.decision !== 'UNPROCESSED') {
      throw new ConflictError('Undo the skipped decision before packaging this parcel.');
    }
    const frozenOrder = readOrderSnapshot(entry.orderSnapshot);
    if (!frozenOrder) throw new DomainError('The saved order snapshot is invalid. Discard this batch and start a new one.', 'INVALID_BATCH_SNAPSHOT');
    await lockOrders(tx, [entry.orderId]);
    await assertOrderSnapshotStillReady(tx, entry.orderId, input.storeId, frozenOrder);

    let savedAllocation = allocationFrom(entry.savedAllocation);
    if (input.decision === 'PACKAGED') {
      const allocation = savedAllocation ?? allocationFrom(entry.suggestion);
      if (!allocation) throw new DomainError('This parcel has no valid saved rack suggestion. Refresh the page.', 'INVALID_RACK_SUGGESTION');
      const itemIds = entries.flatMap((row) => readOrderSnapshot(row.orderSnapshot)?.lines.map((line) => line.stockItemId) ?? []);
      const rackState = await loadRackState(tx, input.storeId, itemIds);
      const conflicts = validateReadyParcelAllocation({
        allocation,
        lines: snapshotLines(frozenOrder),
        rackStocks: rackState.rackStocks,
        packagedAllocations: packagedAllocations(entries, entry.id),
        pendingByStockItem: rackState.pendingByStockItem,
      });
      if (conflicts.length > 0) {
        throw new ConflictError(`This frozen rack pick is no longer valid: ${conflicts[0]} Refresh the suggestion only if no allocation has been frozen.`);
      }
      if (!savedAllocation) savedAllocation = allocation;
    }

    const now = new Date();
    const updated = await tx.readyParcelBatchOrder.updateMany({
      where: { id: entry.id, batchId: input.batchId, version: input.expectedEntryVersion },
      data: {
        decision: input.decision,
        ...(input.decision === 'PACKAGED' ? { savedAllocation: savedAllocation as unknown as Prisma.InputJsonValue } : {}),
        decisionAt: now,
        decisionById: user.id,
        decisionByName: user.name,
        version: { increment: 1 },
      },
    });
    if (updated.count !== 1) throw new VersionConflictError('Ready Parcel parcel');
    const batchUpdated = await tx.readyParcelBatch.updateMany({
      where: { id: input.batchId, version: input.expectedBatchVersion, status: 'IN_PROGRESS' },
      data: { version: { increment: 1 } },
    });
    if (batchUpdated.count !== 1) throw new VersionConflictError('Ready Parcel batch');
    await createEvent(tx, {
      batchId: input.batchId,
      eventType: input.decision === 'PACKAGED' ? 'PARCEL_PACKAGED' : 'PACKAGE_UNCHECKED',
      user,
      sequence: entry.sequence,
      fromDecision: entry.decision,
      toDecision: input.decision,
      detail: { orderId: entry.orderId, allocationFrozen: input.decision === 'PACKAGED' },
    });
    const changedEntries = entries.map((row) => row.id === entry.id ? {
      ...row,
      decision: input.decision,
      savedAllocation: savedAllocation as unknown as Prisma.JsonValue | null,
      version: row.version + 1,
    } : row);
    await refreshUnfrozenSuggestions(tx, input.storeId, changedEntries);
    await recordActivity(tx, user, {
      module: 'inventory.ready-parcel',
      action: input.decision === 'PACKAGED' ? 'READY_PARCEL_DECISION_PACKAGED' : 'READY_PARCEL_DECISION_UNPROCESSED',
      entityType: 'ReadyParcelBatchOrder',
      entityId: entry.id,
      entityRef: frozenOrder.code,
      storeId: input.storeId,
      afterData: { decision: input.decision, sequence: entry.sequence },
    });
  });
}

export async function skipReadyParcelOrder(
  user: SessionUser,
  input: {
    storeId: string;
    batchId: string;
    expectedBatchVersion: number;
    entryId: string;
    expectedEntryVersion: number;
    expectedSequence: number;
    confirmation: 'SKIP';
    idempotencyKey: string;
  },
): Promise<void> {
  requireCapability(user, 'inventory.ready_parcel.update');
  assertStoreAccess(user, input.storeId);
  return withTransaction(async (tx) => {
    await reserveIdempotencyKey(tx, input.idempotencyKey, `${READY_PARCEL_SCOPE}.skip`);
    await lockStore(tx, user, input.storeId);
    const batch = await lockBatch(tx, input);
    if (batch.status !== 'IN_PROGRESS') throw new ConflictError('Resume the batch before skipping an order.');
    await lockEntries(tx, input.batchId);
    const entries = (await tx.readyParcelBatchOrder.findMany({ where: { batchId: input.batchId }, orderBy: { sequence: 'asc' } })).map(entryRecord);
    const entry = entries.find((row) => row.id === input.entryId);
    if (!entry) throw new NotFoundError('Parcel in Ready Parcel batch');
    if (entry.sequence !== input.expectedSequence || entry.sequence !== batch.currentSequence) throw new ConflictError('Navigate to this parcel again before skipping.');
    if (entry.version !== input.expectedEntryVersion) throw new VersionConflictError('Ready Parcel parcel');
    if (entry.decision === 'SKIPPED') throw new ConflictError('This parcel is already skipped.');
    const frozenOrder = readOrderSnapshot(entry.orderSnapshot);
    if (!frozenOrder) throw new DomainError('The saved order snapshot is invalid. Discard this batch and start a new one.', 'INVALID_BATCH_SNAPSHOT');
    await lockOrders(tx, [entry.orderId]);
    await assertOrderSnapshotStillReady(tx, entry.orderId, input.storeId, frozenOrder);

    const updated = await tx.readyParcelBatchOrder.updateMany({
      where: { id: entry.id, batchId: input.batchId, version: input.expectedEntryVersion },
      data: {
        decision: 'SKIPPED',
        decisionAt: new Date(),
        decisionById: user.id,
        decisionByName: user.name,
        version: { increment: 1 },
      },
    });
    if (updated.count !== 1) throw new VersionConflictError('Ready Parcel parcel');
    const batchUpdated = await tx.readyParcelBatch.updateMany({
      where: { id: input.batchId, version: input.expectedBatchVersion, status: 'IN_PROGRESS' },
      data: { version: { increment: 1 } },
    });
    if (batchUpdated.count !== 1) throw new VersionConflictError('Ready Parcel batch');
    await createEvent(tx, {
      batchId: input.batchId,
      eventType: 'PARCEL_SKIPPED',
      user,
      sequence: entry.sequence,
      fromDecision: entry.decision,
      toDecision: 'SKIPPED',
      detail: { orderId: entry.orderId, inventoryMovement: false },
    });
    const changedEntries = entries.map((row) => row.id === entry.id ? { ...row, decision: 'SKIPPED' as const, version: row.version + 1 } : row);
    await refreshUnfrozenSuggestions(tx, input.storeId, changedEntries);
    await recordActivity(tx, user, {
      module: 'inventory.ready-parcel',
      action: 'READY_PARCEL_ORDER_SKIPPED',
      entityType: 'ReadyParcelBatchOrder',
      entityId: entry.id,
      entityRef: frozenOrder.code,
      storeId: input.storeId,
      afterData: { decision: 'SKIPPED', sequence: entry.sequence },
    });
  });
}

export async function refreshReadyParcelSuggestion(
  user: SessionUser,
  input: {
    storeId: string;
    batchId: string;
    expectedBatchVersion: number;
    entryId: string;
    expectedEntryVersion: number;
    idempotencyKey: string;
  },
): Promise<void> {
  requireCapability(user, 'inventory.ready_parcel.update');
  assertStoreAccess(user, input.storeId);
  return withTransaction(async (tx) => {
    await reserveIdempotencyKey(tx, input.idempotencyKey, `${READY_PARCEL_SCOPE}.refresh-suggestion`);
    await lockStore(tx, user, input.storeId);
    const batch = await lockBatch(tx, input);
    if (batch.status !== 'IN_PROGRESS') throw new ConflictError('Resume the batch before refreshing a suggestion.');
    await lockEntries(tx, input.batchId);
    const entries = (await tx.readyParcelBatchOrder.findMany({ where: { batchId: input.batchId }, orderBy: { sequence: 'asc' } })).map(entryRecord);
    const entry = entries.find((row) => row.id === input.entryId);
    if (!entry) throw new NotFoundError('Parcel in Ready Parcel batch');
    if (entry.sequence !== batch.currentSequence) throw new ConflictError('Navigate to this parcel before refreshing its suggestion.');
    if (entry.version !== input.expectedEntryVersion) throw new VersionConflictError('Ready Parcel parcel');
    if (entry.decision === 'PACKAGED' || allocationFrom(entry.savedAllocation)) {
      throw new ConflictError('This parcel has a frozen rack allocation. It cannot be silently recalculated; uncheck it or discard the batch.');
    }
    const frozenOrder = readOrderSnapshot(entry.orderSnapshot);
    if (!frozenOrder) throw new DomainError('The saved order snapshot is invalid. Discard this batch and start a new one.', 'INVALID_BATCH_SNAPSHOT');
    await lockOrders(tx, [entry.orderId]);
    await assertOrderSnapshotStillReady(tx, entry.orderId, input.storeId, frozenOrder);
    const stockItemIds = entries.flatMap((row) => readOrderSnapshot(row.orderSnapshot)?.lines.map((line) => line.stockItemId) ?? []);
    const rackState = await loadRackState(tx, input.storeId, stockItemIds);
    const suggestion = suggestReadyParcelAllocation({
      lines: snapshotLines(frozenOrder),
      rackStocks: rackState.rackStocks,
      packagedAllocations: packagedAllocations(entries),
      pendingByStockItem: rackState.pendingByStockItem,
    });
    const updatedEntry = await tx.readyParcelBatchOrder.updateMany({
      where: { id: entry.id, version: input.expectedEntryVersion },
      data: { suggestion: suggestion as unknown as Prisma.InputJsonValue, version: { increment: 1 } },
    });
    if (updatedEntry.count !== 1) throw new VersionConflictError('Ready Parcel parcel');
    const updatedBatch = await tx.readyParcelBatch.updateMany({
      where: { id: input.batchId, version: input.expectedBatchVersion, status: 'IN_PROGRESS' },
      data: { version: { increment: 1 } },
    });
    if (updatedBatch.count !== 1) throw new VersionConflictError('Ready Parcel batch');
    await createEvent(tx, {
      batchId: input.batchId,
      eventType: 'SUGGESTION_REFRESHED',
      user,
      sequence: entry.sequence,
      detail: { orderId: entry.orderId },
    });
  });
}

export async function resetReadyParcelAllocation(
  user: SessionUser,
  input: {
    storeId: string;
    batchId: string;
    expectedBatchVersion: number;
    entryId: string;
    expectedEntryVersion: number;
    idempotencyKey: string;
  },
): Promise<void> {
  requireCapability(user, 'inventory.ready_parcel.update');
  assertStoreAccess(user, input.storeId);
  return withTransaction(async (tx) => {
    await reserveIdempotencyKey(tx, input.idempotencyKey, `${READY_PARCEL_SCOPE}.reset-allocation`);
    await lockStore(tx, user, input.storeId);
    const batch = await lockBatch(tx, input);
    if (batch.status !== 'IN_PROGRESS') throw new ConflictError('Resume the batch before resetting a rack allocation.');
    await lockEntries(tx, input.batchId);
    const entries = (await tx.readyParcelBatchOrder.findMany({ where: { batchId: input.batchId }, orderBy: { sequence: 'asc' } })).map(entryRecord);
    const entry = entries.find((row) => row.id === input.entryId);
    if (!entry) throw new NotFoundError('Parcel in Ready Parcel batch');
    if (entry.sequence !== batch.currentSequence) throw new ConflictError('Navigate to this parcel before resetting its rack allocation.');
    if (entry.version !== input.expectedEntryVersion) throw new VersionConflictError('Ready Parcel parcel');
    if (entry.decision === 'PACKAGED') throw new ConflictError('Uncheck or skip this package decision before resetting its frozen rack allocation.');
    if (entry.savedAllocation === null) throw new ConflictError('This parcel has no frozen rack allocation to reset.');
    const frozenOrder = readOrderSnapshot(entry.orderSnapshot);
    if (!frozenOrder) throw new DomainError('The saved order snapshot is invalid. Discard this batch and start a new one.', 'INVALID_BATCH_SNAPSHOT');
    await lockOrders(tx, [entry.orderId]);
    await assertOrderSnapshotStillReady(tx, entry.orderId, input.storeId, frozenOrder);
    const stockItemIds = entries.flatMap((row) => readOrderSnapshot(row.orderSnapshot)?.lines.map((line) => line.stockItemId) ?? []);
    const rackState = await loadRackState(tx, input.storeId, stockItemIds);
    const suggestion = suggestReadyParcelAllocation({
      lines: snapshotLines(frozenOrder),
      rackStocks: rackState.rackStocks,
      packagedAllocations: packagedAllocations(entries, entry.id),
      pendingByStockItem: rackState.pendingByStockItem,
    });
    const updatedEntry = await tx.readyParcelBatchOrder.updateMany({
      where: { id: entry.id, batchId: input.batchId, version: input.expectedEntryVersion },
      data: {
        savedAllocation: Prisma.DbNull,
        suggestion: suggestion as unknown as Prisma.InputJsonValue,
        version: { increment: 1 },
      },
    });
    if (updatedEntry.count !== 1) throw new VersionConflictError('Ready Parcel parcel');
    const updatedBatch = await tx.readyParcelBatch.updateMany({
      where: { id: input.batchId, version: input.expectedBatchVersion, status: 'IN_PROGRESS' },
      data: { version: { increment: 1 } },
    });
    if (updatedBatch.count !== 1) throw new VersionConflictError('Ready Parcel batch');
    await createEvent(tx, {
      batchId: input.batchId,
      eventType: 'ALLOCATION_RESET',
      user,
      sequence: entry.sequence,
      detail: { orderId: entry.orderId, allocationReleased: true },
    });
    await recordActivity(tx, user, {
      module: 'inventory.ready-parcel',
      action: 'READY_PARCEL_ALLOCATION_RESET',
      entityType: 'ReadyParcelBatchOrder',
      entityId: entry.id,
      entityRef: frozenOrder.code,
      storeId: input.storeId,
      afterData: { decision: entry.decision, sequence: entry.sequence, allocationReleased: true },
    });
  });
}

export async function navigateReadyParcelBatch(
  user: SessionUser,
  input: { storeId: string; batchId: string; expectedBatchVersion: number; sequence: number; idempotencyKey: string },
): Promise<void> {
  requireCapability(user, 'inventory.ready_parcel.update');
  assertStoreAccess(user, input.storeId);
  return withTransaction(async (tx) => {
    await reserveIdempotencyKey(tx, input.idempotencyKey, `${READY_PARCEL_SCOPE}.navigate`);
    await lockStore(tx, user, input.storeId);
    const batch = await lockBatch(tx, input);
    if (batch.status !== 'IN_PROGRESS') throw new ConflictError('Resume the batch before navigating.');
    const lastSequence = await tx.readyParcelBatchOrder.count({ where: { batchId: input.batchId } });
    if (input.sequence < 1 || input.sequence > lastSequence) throw new ValidationError('Choose an order number in this batch.');
    const updated = await tx.readyParcelBatch.updateMany({
      where: { id: input.batchId, version: input.expectedBatchVersion, status: 'IN_PROGRESS' },
      data: { currentSequence: input.sequence, version: { increment: 1 } },
    });
    if (updated.count !== 1) throw new VersionConflictError('Ready Parcel batch');
    await createEvent(tx, {
      batchId: input.batchId,
      eventType: 'NAVIGATED',
      user,
      sequence: input.sequence,
      detail: { fromSequence: batch.currentSequence },
    });
  });
}

export async function pauseReadyParcelBatch(
  user: SessionUser,
  input: { storeId: string; batchId: string; expectedBatchVersion: number; idempotencyKey: string },
): Promise<void> {
  requireCapability(user, 'inventory.ready_parcel.update');
  assertStoreAccess(user, input.storeId);
  return withTransaction(async (tx) => {
    await reserveIdempotencyKey(tx, input.idempotencyKey, `${READY_PARCEL_SCOPE}.pause`);
    await lockStore(tx, user, input.storeId);
    const batch = await lockBatch(tx, input);
    if (batch.status !== 'IN_PROGRESS') throw new ConflictError('Only an active batch can be paused.');
    const updated = await tx.readyParcelBatch.updateMany({
      where: { id: input.batchId, version: input.expectedBatchVersion, status: 'IN_PROGRESS' },
      data: { status: 'PAUSED', pausedAt: new Date(), version: { increment: 1 } },
    });
    if (updated.count !== 1) throw new VersionConflictError('Ready Parcel batch');
    await createEvent(tx, { batchId: input.batchId, eventType: 'BATCH_PAUSED', user });
    await recordActivity(tx, user, {
      module: 'inventory.ready-parcel', action: 'READY_PARCEL_BATCH_PAUSED', entityType: 'ReadyParcelBatch',
      entityId: input.batchId, storeId: input.storeId, beforeData: { status: batch.status }, afterData: { status: 'PAUSED' },
    });
  });
}

export async function resumeReadyParcelBatch(
  user: SessionUser,
  input: { storeId: string; batchId: string; expectedBatchVersion: number; idempotencyKey: string },
): Promise<void> {
  requireCapability(user, 'inventory.ready_parcel.update');
  assertStoreAccess(user, input.storeId);
  return withTransaction(async (tx) => {
    await reserveIdempotencyKey(tx, input.idempotencyKey, `${READY_PARCEL_SCOPE}.resume`);
    await lockStore(tx, user, input.storeId);
    const batch = await lockBatch(tx, input);
    if (batch.status !== 'PAUSED') throw new ConflictError('Only a paused batch can be resumed.');
    const updated = await tx.readyParcelBatch.updateMany({
      where: { id: input.batchId, version: input.expectedBatchVersion, status: 'PAUSED' },
      data: {
        status: 'IN_PROGRESS',
        pausedAt: null,
        resumedById: user.id,
        resumedByName: user.name,
        version: { increment: 1 },
      },
    });
    if (updated.count !== 1) throw new VersionConflictError('Ready Parcel batch');
    await createEvent(tx, { batchId: input.batchId, eventType: 'BATCH_RESUMED', user, detail: { fromStatus: batch.status } });
    await recordActivity(tx, user, {
      module: 'inventory.ready-parcel', action: 'READY_PARCEL_BATCH_RESUMED', entityType: 'ReadyParcelBatch',
      entityId: input.batchId, storeId: input.storeId, beforeData: { status: batch.status }, afterData: { status: 'IN_PROGRESS' },
    });
  });
}

export async function discardReadyParcelBatch(
  user: SessionUser,
  input: { storeId: string; batchId: string; expectedBatchVersion: number; confirmation: 'DISCARD'; idempotencyKey: string },
): Promise<void> {
  requireCapability(user, 'inventory.ready_parcel.discard');
  assertStoreAccess(user, input.storeId);
  return withTransaction(async (tx) => {
    await reserveIdempotencyKey(tx, input.idempotencyKey, `${READY_PARCEL_SCOPE}.discard`);
    await lockStore(tx, user, input.storeId);
    const batch = await lockBatch(tx, input);
    if (!UNFINISHED.includes(batch.status as (typeof UNFINISHED)[number])) throw new ConflictError('Completed or already discarded batches cannot be discarded.');
    const updated = await tx.readyParcelBatch.updateMany({
      where: { id: input.batchId, version: input.expectedBatchVersion, status: { in: [...UNFINISHED] } },
      data: {
        status: 'DISCARDED',
        discardedAt: new Date(),
        discardedById: user.id,
        discardedByName: user.name,
        version: { increment: 1 },
      },
    });
    if (updated.count !== 1) throw new VersionConflictError('Ready Parcel batch');
    await createEvent(tx, { batchId: input.batchId, eventType: 'BATCH_DISCARDED', user, detail: { noInventoryMovement: true } });
    await recordActivity(tx, user, {
      module: 'inventory.ready-parcel', action: 'READY_PARCEL_BATCH_DISCARDED', entityType: 'ReadyParcelBatch',
      entityId: input.batchId, storeId: input.storeId, beforeData: { status: batch.status }, afterData: { status: 'DISCARDED' },
    });
  });
}

function movementForPackagedLine(
  order: ReadyParcelOrderSnapshot,
  line: ReadyParcelOrderSnapshot['lines'][number],
  operationId: string,
): MovementInput {
  const movement = movementForLineTransition({
    stockItemId: line.stockItemId,
    from: 'READY_TO_DISPATCH',
    to: 'DISPATCHED',
    quantity: line.quantity,
    transitStoreId: order.storeId,
    orderStoreId: order.storeId,
    reference: {
      id: order.id,
      number: order.code,
      lineId: line.id,
      reason: 'Ready Parcel batch confirmed',
      operationId,
    },
  });
  if (!movement) throw new DomainError(`No inventory movement was planned for ${order.code}.`, 'READY_PARCEL_MOVEMENT_MISSING');
  return { ...movement, idempotencyKey: `ready-parcel:${operationId}:${line.id}` };
}

export async function confirmReadyParcelBatch(
  user: SessionUser,
  input: { storeId: string; batchId: string; expectedBatchVersion: number; idempotencyKey: string },
): Promise<{ completedAt: string; packagedCount: number; skippedCount: number }> {
  requireCapability(user, 'inventory.ready_parcel.confirm');
  requireCapability(user, 'inventory.racks.out');
  assertStoreAccess(user, input.storeId);
  return withTransaction(async (tx) => {
    await reserveIdempotencyKey(tx, input.idempotencyKey, `${READY_PARCEL_SCOPE}.confirm`);
    const store = await lockStore(tx, user, input.storeId);
    const batch = await lockBatch(tx, input);
    if (batch.status !== 'IN_PROGRESS') throw new ConflictError('Resume the batch before confirming its rack movements.');
    await lockEntries(tx, input.batchId);
    const entries = (await tx.readyParcelBatchOrder.findMany({ where: { batchId: input.batchId }, orderBy: { sequence: 'asc' } })).map(entryRecord);
    if (entries.length === 0) throw new ConflictError('This batch has no orders to confirm.');
    const unprocessed = entries.filter((entry) => entry.decision === 'UNPROCESSED');
    if (unprocessed.length > 0) throw new ConflictError(`All parcels must be packaged or skipped before confirmation (${unprocessed.length} remain).`);

    const frozenOrders = new Map<string, ReadyParcelOrderSnapshot>();
    for (const entry of entries) {
      const frozen = readOrderSnapshot(entry.orderSnapshot);
      if (!frozen) throw new DomainError('An order snapshot is invalid. Discard this batch and start a new one.', 'INVALID_BATCH_SNAPSHOT');
      frozenOrders.set(entry.id, frozen);
    }
    await lockOrders(tx, entries.map((entry) => entry.orderId));
    const liveOrders = new Map<string, ReadyParcelOrderRecord>();
    for (const entry of entries) {
      const frozen = frozenOrders.get(entry.id)!;
      liveOrders.set(entry.id, await assertOrderSnapshotStillReady(tx, entry.orderId, store.id, frozen));
    }

    const allStockItemIds = entries.flatMap((entry) => frozenOrders.get(entry.id)!.lines.map((line) => line.stockItemId));
    const rackState = await loadRackState(tx, store.id, allStockItemIds);
    const allPackaged = entries.filter((entry) => entry.decision === 'PACKAGED');
    for (const entry of allPackaged) {
      const frozenOrder = frozenOrders.get(entry.id)!;
      const allocation = allocationFrom(entry.savedAllocation);
      if (!allocation) throw new ConflictError(`Order ${frozenOrder.code} has no persisted rack allocation. Nothing was moved.`);
      const conflicts = validateReadyParcelAllocation({
        allocation,
        lines: snapshotLines(frozenOrder),
        rackStocks: rackState.rackStocks,
        packagedAllocations: packagedAllocations(entries, entry.id),
        pendingByStockItem: rackState.pendingByStockItem,
      });
      if (conflicts.length > 0) throw new ConflictError(`Order ${frozenOrder.code} cannot be packed from its frozen rack pick: ${conflicts[0]} Nothing was moved.`);
    }

    const movementPlans: Array<{ entryId: string; orderLineId: string; movement: MovementInput }> = [];
    const operationId = `ready-parcel-${batch.id}`.slice(0, 60);
    for (const entry of allPackaged) {
      const frozen = frozenOrders.get(entry.id)!;
      for (const line of frozen.lines) {
        movementPlans.push({ entryId: entry.id, orderLineId: line.id, movement: movementForPackagedLine(frozen, line, operationId) });
      }
    }
    const appliedMovements = await applyMovements(
      tx,
      movementPlans.map((plan) => plan.movement),
      { actorId: user.id, actorName: user.name, referenceLabel: `Ready Parcel ${batch.id}` },
    );
    const movementIdByLineId = new Map(movementPlans.map((plan, index) => [plan.orderLineId, appliedMovements[index]!.movementId]));

    const totalOutByStockItem = new Map<string, number>();
    const remainingOutByStockItem = new Map<string, number>();
    for (const plan of movementPlans) {
      totalOutByStockItem.set(plan.movement.stockItemId, (totalOutByStockItem.get(plan.movement.stockItemId) ?? 0) + plan.movement.quantity);
    }
    for (const [stockItemId, total] of totalOutByStockItem) remainingOutByStockItem.set(stockItemId, total);
    const liveRackStocks = new Map(rackState.rackStocks.map((stock) => [rackStockKey(stock.rackId, stock.stockItemId), {
      quantity: stock.quantity,
      version: stock.version,
    }]));
    const rackMutationsByEntry = new Map<string, Array<{
      rackId: string;
      rackNumber: number;
      stockItemId: string;
      rackStockId: string;
      quantity: number;
      beforeQuantity: number;
      afterQuantity: number;
      beforeVersion: number;
      afterVersion: number;
    }>>();
    for (const entry of allPackaged) {
      const allocation = allocationFrom(entry.savedAllocation)!;
      const mutationsForEntry: NonNullable<ReturnType<typeof rackMutationsByEntry.get>> = [];
      for (const variant of allocation.variants) {
        if (variant.allocations.length === 0) continue;
        const remainingOut = remainingOutByStockItem.get(variant.stockItemId) ?? 0;
        const pending = await tx.rackPending.findUnique({ where: { storeId_stockItemId: { storeId: store.id, stockItemId: variant.stockItemId } } });
        if (!pending || pending.pendingIn !== 0 || pending.pendingOut !== remainingOut) {
          throw new ConflictError(`Pending rack work for ${variant.stockItemId} changed before confirmation. Nothing was moved.`);
        }
        const rows = variant.allocations.map((rack) => {
          const current = liveRackStocks.get(rackStockKey(rack.rackId, variant.stockItemId));
          if (!current) throw new ConflictError(`Rack ${rack.rackNumber} is no longer available. Nothing was moved.`);
          return {
            rackId: rack.rackId,
            quantity: rack.quantity,
            expectedRackQuantity: current.quantity,
            expectedStockVersion: current.version,
          };
        });
        const quantityOut = rows.reduce((sum, row) => sum + row.quantity, 0);
        const result = await applyRackOutPlanInTransaction(user, tx, {
          storeId: store.id,
          stockItemId: variant.stockItemId,
          expectedPendingVersion: pending.version,
          expectedPendingOut: pending.pendingOut,
          rows,
        }, { activityAction: 'READY_PARCEL_RACK_OUT', requireNoPendingIn: true });
        const expectedAfter = remainingOut - quantityOut;
        if (result.pendingOutRemaining !== expectedAfter) {
          throw new ConflictError(`Rack-out work for ${variant.stockItemId} was not fully applied. Nothing was moved.`);
        }
        remainingOutByStockItem.set(variant.stockItemId, expectedAfter);
        for (const mutation of result.rackMutations) {
          liveRackStocks.set(rackStockKey(mutation.rackId, variant.stockItemId), {
            quantity: mutation.afterQuantity,
            version: mutation.afterVersion,
          });
          mutationsForEntry.push({ ...mutation, stockItemId: variant.stockItemId });
        }
      }
      rackMutationsByEntry.set(entry.id, mutationsForEntry);
    }
    if ([...remainingOutByStockItem.values()].some((quantity) => quantity !== 0)) {
      throw new ConflictError('Not every pending rack-out movement was cleared. Nothing was moved.');
    }

    const completedAt = new Date();
    const packagedCount = allPackaged.length;
    const skippedCount = entries.filter((entry) => entry.decision === 'SKIPPED').length;
    const completedOrders: ReadyParcelCompletedOrderSnapshot[] = [];
    for (const entry of entries) {
      const frozenOrder = frozenOrders.get(entry.id)!;
      const allocation = entry.decision === 'PACKAGED' ? allocationFrom(entry.savedAllocation) : null;
      const movementIds = entry.decision === 'PACKAGED'
        ? frozenOrder.lines.map((line) => movementIdByLineId.get(line.id)).filter((id): id is string => Boolean(id))
        : [];
      const rackMutations = allocation ? rackMutationsByEntry.get(entry.id) ?? [] : [];
      if (entry.decision === 'PACKAGED') {
        const live = liveOrders.get(entry.id)!;
        const claimed = await tx.order.updateMany({
          where: { id: live.id, status: 'READY_TO_DISPATCH', version: live.version, readyParcelRackOutBatchId: null },
          data: {
            status: 'PACKAGED',
            packagedAt: completedAt,
            packagedById: user.id,
            packagedByName: user.name,
            readyParcelRackOutBatchId: batch.id,
            version: { increment: 1 },
          },
        });
        if (claimed.count !== 1) throw new VersionConflictError('order');
        await tx.orderStatusHistory.create({
          data: {
            orderId: live.id,
            fromStatus: 'READY_TO_DISPATCH',
            toStatus: 'PACKAGED',
            scope: 'ORDER',
            reason: `Ready Parcel batch ${batch.id} confirmed`,
            actorId: user.id,
            actorName: user.name,
          },
        });
        await tx.orderDeliveryLog.create({
          data: { orderId: live.id, event: 'PACKAGED', detail: `Ready Parcel batch ${batch.id} confirmed`, actorId: user.id, actorName: user.name },
        });
        await tx.readyParcelBatchOrder.update({
          where: { id: entry.id },
          data: {
            movementIds: movementIds as unknown as Prisma.InputJsonValue,
            rackMutations: rackMutations as unknown as Prisma.InputJsonValue,
          },
        });
        await recordActivity(tx, user, {
          module: 'orders',
          action: 'ORDER_PACKAGED',
          entityType: 'Order',
          entityId: live.id,
          entityRef: live.code,
          storeId: live.storeId,
          afterData: { status: 'PACKAGED', batchId: batch.id, movementIds, rackMutations },
        });
      }
      completedOrders.push({
        sequence: entry.sequence,
        decision: entry.decision as 'PACKAGED' | 'SKIPPED',
        order: frozenOrder,
        allocation,
        movementIds,
        rackMutations,
      });
    }
    const finalSnapshot: ReadyParcelFinalSnapshot = {
      snapshotVersion: 1,
      batchId: batch.id,
      store: { id: store.id, name: store.name },
      createdBy: { id: batch.createdById, name: batch.createdByName },
      confirmedBy: { id: user.id, name: user.name },
      createdAt: batch.createdAt.toISOString(),
      completedAt: completedAt.toISOString(),
      rackMutations: completedOrders.flatMap((order) => order.rackMutations),
      totalOrders: entries.length,
      packagedCount,
      skippedCount,
      orders: completedOrders,
    };
    const updatedBatch = await tx.readyParcelBatch.updateMany({
      where: { id: batch.id, version: input.expectedBatchVersion, status: 'IN_PROGRESS' },
      data: {
        status: 'COMPLETED',
        completedAt,
        confirmedById: user.id,
        confirmedByName: user.name,
        snapshot: finalSnapshot as unknown as Prisma.InputJsonValue,
        version: { increment: 1 },
      },
    });
    if (updatedBatch.count !== 1) throw new VersionConflictError('Ready Parcel batch');
    await createEvent(tx, {
      batchId: batch.id,
      eventType: 'BATCH_CONFIRMED',
      user,
      detail: { packagedCount, skippedCount, movementIds: movementPlans.map((plan) => movementIdByLineId.get(plan.orderLineId)).filter(Boolean) },
    });
    await recordActivity(tx, user, {
      module: 'inventory.ready-parcel',
      action: 'READY_PARCEL_BATCH_CONFIRMED',
      entityType: 'ReadyParcelBatch',
      entityId: batch.id,
      entityRef: `${packagedCount} packaged · ${skippedCount} skipped`,
      storeId: store.id,
      beforeData: { status: batch.status },
      afterData: { status: 'COMPLETED', packagedCount, skippedCount },
    });
    return { completedAt: completedAt.toISOString(), packagedCount, skippedCount };
  });
}
