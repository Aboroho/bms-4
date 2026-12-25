import 'server-only';

import { Prisma } from '@prisma/client';
import { withTransaction } from '@/lib/db-utils';
import { ConflictError, DomainError, NotFoundError, VersionConflictError } from '@/lib/errors';
import { logger } from '@/lib/logging';
import { reserveIdempotencyKey } from '@/lib/idempotency';
import { recordActivity } from '@/lib/activity';
import { suggestReadyParcelAllocation, validateReadyParcelAllocation } from '@/features/inventory/domain/policies/ready-parcel.policy';
import { firstReadyParcelMessage, stockItemLabelsFromLines } from '@/features/inventory/domain/ready-parcel-messages';
import type { ReadyParcelEntryView, ReadyParcelMutationResult } from '@/features/inventory/domain/ready-parcel.types';
import { allocationFrom, assertStoreAccess, buildEntryView, decisionCounts, loadRackState, packagedAllocations, readOrderSnapshot, requireCapability, snapshotLines, type RackState } from '../queries/ready-parcel-page';
import { READY_PARCEL_SCOPE, createEvent, rackShortages, assertOrderSnapshotStillReady, refreshUnfrozenSuggestions } from './ready-parcel-support';
import { lockStore, lockBatch, lockEntries, lockOrders } from './ready-parcel-locks';
import { type SessionUser } from '@/lib/auth/session';

/**
 * Parcel mutations validate by *identity*, not by saved position: the entry
 * must belong to this batch and store, the batch must be in progress and
 * carry the expected version, the entry must carry the expected version, and
 * (for skip) the sequence the operator believes they are skipping. Where the
 * operator happens to be *browsing* is client-side state and is never a
 * server condition — `currentSequence` is only the resume bookmark that
 * meaningful mutations update.
 */
function mutationResult(
  entries: Awaited<ReturnType<typeof refreshUnfrozenSuggestions>>['entries'],
  targetId: string,
  changedIds: string[],
  rackState: RackState,
  batchVersion: number,
  currentSequence: number,
): ReadyParcelMutationResult {
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  const target = byId.get(targetId);
  if (!target) throw new NotFoundError('Parcel in Ready Parcel batch');
  const refreshed: ReadyParcelEntryView[] = changedIds
    .filter((id) => id !== targetId)
    .map((id) => byId.get(id))
    .filter((entry): entry is NonNullable<typeof entry> => Boolean(entry))
    .map((entry) => buildEntryView(entry, entries, rackState));
  return {
    entry: buildEntryView(target, entries, rackState),
    refreshed,
    batchVersion,
    currentSequence,
    counts: decisionCounts(entries),
  };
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
): Promise<ReadyParcelMutationResult> {
  requireCapability(user, 'inventory.ready_parcel.update');
  assertStoreAccess(user, input.storeId);
  return withTransaction(async (tx) => {
    await reserveIdempotencyKey(tx, input.idempotencyKey, `${READY_PARCEL_SCOPE}.decision`);
    await lockStore(tx, user, input.storeId);
    const batch = await lockBatch(tx, input);
    if (batch.status !== 'IN_PROGRESS') throw new ConflictError('Resume the batch before changing parcel decisions.');
    const entries = await lockEntries(tx, input.batchId);
    const entry = entries.find((row) => row.id === input.entryId);
    if (!entry) throw new NotFoundError('Parcel in Ready Parcel batch');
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
    let rackState: RackState | undefined;
    if (input.decision === 'PACKAGED') {
      const allocation = savedAllocation ?? allocationFrom(entry.suggestion);
      if (!allocation) throw new DomainError('The rack suggestion for this parcel is missing. Refresh the page and try again.', 'INVALID_RACK_SUGGESTION');
      const itemIds = entries.flatMap((row) => readOrderSnapshot(row.orderSnapshot)?.lines.map((line) => line.stockItemId) ?? []);
      rackState = await loadRackState(tx, input.storeId, itemIds);
      const otherPackaged = packagedAllocations(entries, entry.id);
      const shortages = rackShortages(frozenOrder, rackState, otherPackaged);
      if (shortages.length > 0) throw new ConflictError(shortages.join('\n'));
      const conflicts = validateReadyParcelAllocation({
        allocation,
        lines: snapshotLines(frozenOrder),
        rackStocks: rackState.rackStocks,
        packagedAllocations: otherPackaged,
        pendingByStockItem: rackState.pendingByStockItem,
      });
      if (conflicts.length > 0) {
        logger.warn('Ready Parcel package decision blocked by an invalid frozen rack pick', {
          orderCode: frozenOrder.code,
          issues: conflicts,
        });
        throw new ConflictError(firstReadyParcelMessage(conflicts, stockItemLabelsFromLines(frozenOrder.lines)));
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
    // Saving a decision is a meaningful mutation: it moves the resume
    // bookmark to the parcel that was just decided.
    const bookmark = entry.sequence;
    const batchUpdated = await tx.readyParcelBatch.updateMany({
      where: { id: input.batchId, version: input.expectedBatchVersion, status: 'IN_PROGRESS' },
      data: { currentSequence: bookmark, version: { increment: 1 } },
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
    // The packaging validation already loaded rack state; the suggestion
    // refresh reuses that same snapshot instead of reading racks twice.
    const refreshed = await refreshUnfrozenSuggestions(tx, input.storeId, changedEntries, rackState);
    await recordActivity(tx, user, {
      module: 'inventory.ready-parcel',
      action: input.decision === 'PACKAGED' ? 'READY_PARCEL_DECISION_PACKAGED' : 'READY_PARCEL_DECISION_UNPROCESSED',
      entityType: 'ReadyParcelBatchOrder',
      entityId: entry.id,
      entityRef: frozenOrder.code,
      storeId: input.storeId,
      afterData: { decision: input.decision, sequence: entry.sequence },
    });
    return mutationResult(refreshed.entries, entry.id, refreshed.changedIds, refreshed.rackState, input.expectedBatchVersion + 1, bookmark);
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
): Promise<ReadyParcelMutationResult> {
  requireCapability(user, 'inventory.ready_parcel.update');
  assertStoreAccess(user, input.storeId);
  return withTransaction(async (tx) => {
    await reserveIdempotencyKey(tx, input.idempotencyKey, `${READY_PARCEL_SCOPE}.skip`);
    await lockStore(tx, user, input.storeId);
    const batch = await lockBatch(tx, input);
    if (batch.status !== 'IN_PROGRESS') throw new ConflictError('Resume the batch before skipping an order.');
    const entries = await lockEntries(tx, input.batchId);
    const entry = entries.find((row) => row.id === input.entryId);
    if (!entry) throw new NotFoundError('Parcel in Ready Parcel batch');
    if (entry.sequence !== input.expectedSequence) throw new ConflictError('This parcel is no longer parcel number ' + input.expectedSequence + '. Refresh the batch before skipping.');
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
    // Skipping advances the resume bookmark past the skipped parcel (one
    // past the last parcel is the final overview), but never moves it
    // backwards: skipping a parcel behind the bookmark leaves it alone.
    const advancedTo = Math.min(entry.sequence + 1, entries.length + 1);
    const bookmark = Math.max(batch.currentSequence, advancedTo);
    const batchUpdated = await tx.readyParcelBatch.updateMany({
      where: { id: input.batchId, version: input.expectedBatchVersion, status: 'IN_PROGRESS' },
      data: { currentSequence: bookmark, version: { increment: 1 } },
    });
    if (batchUpdated.count !== 1) throw new VersionConflictError('Ready Parcel batch');
    await createEvent(tx, {
      batchId: input.batchId,
      eventType: 'PARCEL_SKIPPED',
      user,
      sequence: entry.sequence,
      fromDecision: entry.decision,
      toDecision: 'SKIPPED',
      detail: { orderId: entry.orderId, inventoryMovement: false, advancedToSequence: bookmark, openedOverview: bookmark > entries.length },
    });
    const changedEntries = entries.map((row) => row.id === entry.id ? { ...row, decision: 'SKIPPED' as const, version: row.version + 1 } : row);
    const refreshed = await refreshUnfrozenSuggestions(tx, input.storeId, changedEntries);
    await recordActivity(tx, user, {
      module: 'inventory.ready-parcel',
      action: 'READY_PARCEL_ORDER_SKIPPED',
      entityType: 'ReadyParcelBatchOrder',
      entityId: entry.id,
      entityRef: frozenOrder.code,
      storeId: input.storeId,
      afterData: { decision: 'SKIPPED', sequence: entry.sequence },
    });
    return mutationResult(refreshed.entries, entry.id, refreshed.changedIds, refreshed.rackState, input.expectedBatchVersion + 1, bookmark);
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
): Promise<ReadyParcelMutationResult> {
  requireCapability(user, 'inventory.ready_parcel.update');
  assertStoreAccess(user, input.storeId);
  return withTransaction(async (tx) => {
    await reserveIdempotencyKey(tx, input.idempotencyKey, `${READY_PARCEL_SCOPE}.refresh-suggestion`);
    await lockStore(tx, user, input.storeId);
    const batch = await lockBatch(tx, input);
    if (batch.status !== 'IN_PROGRESS') throw new ConflictError('Resume the batch before refreshing a suggestion.');
    const entries = await lockEntries(tx, input.batchId);
    const entry = entries.find((row) => row.id === input.entryId);
    if (!entry) throw new NotFoundError('Parcel in Ready Parcel batch');
    if (entry.version !== input.expectedEntryVersion) throw new VersionConflictError('Ready Parcel parcel');
    if (entry.decision === 'PACKAGED' || allocationFrom(entry.savedAllocation)) {
      throw new ConflictError('This parcel already has a saved rack selection. Uncheck it first, or discard the batch.');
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
    const changedEntries = entries.map((row) => row.id === entry.id ? {
      ...row,
      suggestion: suggestion as unknown as Prisma.JsonValue,
      version: row.version + 1,
    } : row);
    return mutationResult(changedEntries, entry.id, [], rackState, input.expectedBatchVersion + 1, batch.currentSequence);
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
): Promise<ReadyParcelMutationResult> {
  requireCapability(user, 'inventory.ready_parcel.update');
  assertStoreAccess(user, input.storeId);
  return withTransaction(async (tx) => {
    await reserveIdempotencyKey(tx, input.idempotencyKey, `${READY_PARCEL_SCOPE}.reset-allocation`);
    await lockStore(tx, user, input.storeId);
    const batch = await lockBatch(tx, input);
    if (batch.status !== 'IN_PROGRESS') throw new ConflictError('Resume the batch before resetting a rack allocation.');
    const entries = await lockEntries(tx, input.batchId);
    const entry = entries.find((row) => row.id === input.entryId);
    if (!entry) throw new NotFoundError('Parcel in Ready Parcel batch');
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
    const changedEntries = entries.map((row) => row.id === entry.id ? {
      ...row,
      savedAllocation: null,
      suggestion: suggestion as unknown as Prisma.JsonValue,
      version: row.version + 1,
    } : row);
    return mutationResult(changedEntries, entry.id, [], rackState, input.expectedBatchVersion + 1, batch.currentSequence);
  });
}
