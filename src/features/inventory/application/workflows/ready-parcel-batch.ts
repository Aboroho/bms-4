import 'server-only';

import { Prisma } from '@prisma/client';
import { withTransaction } from '@/lib/db-utils';
import { ConflictError, DomainError, ValidationError, VersionConflictError } from '@/lib/errors';
import { logger } from '@/lib/logging';
import { reserveIdempotencyKey } from '@/lib/idempotency';
import { recordActivity } from '@/lib/activity';
import { applyReadyParcelRackOutsInTransaction, type ReadyParcelRackMutation, type ReadyParcelRackPullGroup } from '@/features/inventory/application/commands/racks';
import { rackStockKey, suggestReadyParcelAllocation, validateReadyParcelAllocation } from '@/features/inventory/domain/policies/ready-parcel.policy';
import { firstReadyParcelMessage, formatItemLabel, stockItemLabelsFromLines } from '@/features/inventory/domain/ready-parcel-messages';
import type { ReadyParcelCompletedOrderSnapshot, ReadyParcelFinalSnapshot, ReadyParcelOrderSnapshot } from '@/features/inventory/domain/ready-parcel.types';
import { READY_ORDER_INCLUDE, ReadyParcelOrderRecord, UNFINISHED, allocationFrom, assertStoreAccess, loadRackState, orderSnapshot, packagedAllocations, pendingWorkBlockedMessage, readOrderSnapshot, readStartReadiness, requireCapability, snapshotLines } from '../queries/ready-parcel-page';
import { READY_PARCEL_SCOPE, createEvent, rackShortages, assertLiveOrderMatchesSnapshot } from './ready-parcel-support';
import { lockStore, lockBatch, lockEntries, lockOrders, lockOrderLines } from './ready-parcel-locks';
import { type SessionUser } from '@/lib/auth/session';
import { ORDER_SEQUENCE_ORDER_BY, orderSequenceSqlOrderBy } from '@/features/orders/domain/order-sequence';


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
      ORDER BY ${Prisma.raw(orderSequenceSqlOrderBy('o'))}
      FOR UPDATE OF o
    `;
    if (orderIds.length === 0) throw new DomainError('There are no eligible Ready-to-dispatch orders in this store.', 'NO_READY_ORDERS');
    const lockedIds = orderIds.map((row) => row.id);
    const orders = await tx.order.findMany({
      where: { id: { in: lockedIds } },
      include: READY_ORDER_INCLUDE,
      // The shared canonical sequence: the same rule the courier and print
      // workflows follow. The entries' persisted `sequence` numbers are
      // assigned from this order and never regenerated afterwards.
      orderBy: ORDER_SEQUENCE_ORDER_BY,
    });
    const stableOrderIds = new Set(lockedIds);
    if (orders.length !== lockedIds.length || orders.some((order) => !stableOrderIds.has(order.id))) {
      throw new ConflictError('Eligible orders changed while the batch was being created. Retry the start action.');
    }
    const requiredStockItemIds = orders.flatMap((order) => order.lines.map((line) => line.stockItemId));
    const rackState = await loadRackState(tx, input.storeId, requiredStockItemIds);

    /*
     * Re-check pending rack work INSIDE the transaction. The page warns before
     * the user presses Start, but rack-in and rack-out work can be created
     * between that page load and this command, so the authoritative check runs
     * here under the same store lock. Only pending work on products that these
     * eligible orders actually require blocks the batch — unrelated pending
     * work elsewhere in the store does not.
     */
    const readiness = await readStartReadiness(tx, input.storeId);
    if (readiness.blocked) {
      logger.warn('Ready Parcel batch start blocked by pending rack work', {
        storeId: input.storeId,
        blockers: readiness.blockers.map((blocker) => ({
          stockItemId: blocker.stockItemId,
          sku: blocker.sku,
          pendingIn: blocker.pendingIn,
          pendingOut: blocker.pendingOut,
        })),
      });
      throw new ConflictError(pendingWorkBlockedMessage(readiness));
    }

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
    if (batch.status !== 'IN_PROGRESS') throw new ConflictError('Resume the batch before confirming its physical rack-out.');
    const entries = await lockEntries(tx, input.batchId);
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
    await lockOrderLines(tx, entries.map((entry) => entry.orderId));
    // One batched read for the whole batch (orders are already locked), then
    // the same live-vs-frozen assertions applied in memory — confirmation
    // cost grows with writes, not with per-order reads.
    const liveOrderRows = await tx.order.findMany({
      where: { id: { in: entries.map((entry) => entry.orderId) } },
      include: READY_ORDER_INCLUDE,
    });
    const liveOrderById = new Map(liveOrderRows.map((order) => [order.id, order]));
    const liveOrders = new Map<string, ReadyParcelOrderRecord>();
    for (const entry of entries) {
      const frozen = frozenOrders.get(entry.id)!;
      const live = liveOrderById.get(entry.orderId);
      if (!live) throw new ConflictError(`Order ${frozen.code} changed after this batch started. Its saved parcel cannot be applied; resume or discard the batch.`);
      assertLiveOrderMatchesSnapshot(live, store.id, frozen);
      liveOrders.set(entry.id, live);
    }

    const allStockItemIds = entries.flatMap((entry) => frozenOrders.get(entry.id)!.lines.map((line) => line.stockItemId));
    const rackState = await loadRackState(tx, store.id, allStockItemIds);
    const allPackaged = entries.filter((entry) => entry.decision === 'PACKAGED');
    for (const entry of allPackaged) {
      const frozenOrder = frozenOrders.get(entry.id)!;
      const allocation = allocationFrom(entry.savedAllocation);
      if (!allocation) throw new ConflictError(`${frozenOrder.code} has no saved rack selection. Nothing was moved.`);
      const otherPackaged = packagedAllocations(entries, entry.id);
      const orderLabels = stockItemLabelsFromLines(frozenOrder.lines);
      const shortages = rackShortages(frozenOrder, rackState, otherPackaged);
      if (shortages.length > 0) throw new ConflictError(`${frozenOrder.code}: ${shortages.join(' ')}`);
      const conflicts = validateReadyParcelAllocation({
        allocation,
        lines: snapshotLines(frozenOrder),
        rackStocks: rackState.rackStocks,
        packagedAllocations: otherPackaged,
        pendingByStockItem: rackState.pendingByStockItem,
      });
      if (conflicts.length > 0) {
        // Staff get one plain sentence; the precise issue codes and stock-item
        // IDs go to the server log where support can use them.
        logger.warn('Ready Parcel confirmation blocked by an invalid frozen rack pick', {
          orderCode: frozenOrder.code,
          issues: conflicts,
        });
        throw new ConflictError(`${frozenOrder.code}: ${firstReadyParcelMessage(conflicts, orderLabels)} Nothing was moved.`);
      }
    }

    const liveRackStocks = new Map(rackState.rackStocks.map((stock) => [rackStockKey(stock.rackId, stock.stockItemId), {
      quantity: stock.quantity,
      version: stock.version,
    }]));
    /*
     * Build every pull first: expected quantities/versions chain through a
     * running in-memory map exactly as the old sequential application
     * observed them, then ONE batched call locks deterministically, validates
     * the same chain against the locked rows, and writes a single aggregate
     * update per (stockItemId, rackId). Per-entry mutation slices (and their
     * activities) come back unchanged.
     */
    const pullGroups: ReadyParcelRackPullGroup[] = [];
    for (const entry of allPackaged) {
      const allocation = allocationFrom(entry.savedAllocation)!;
      const entryOrder = frozenOrders.get(entry.id)!;
      const entryLabels = stockItemLabelsFromLines(entryOrder.lines);
      for (const variant of allocation.variants) {
        if (variant.allocations.length === 0) continue;
        const rows = variant.allocations.map((rack) => {
          const current = liveRackStocks.get(rackStockKey(rack.rackId, variant.stockItemId));
          if (!current) throw new ConflictError(`Rack ${rack.rackNumber} is no longer available. Nothing was removed.`);
          const expected = {
            rackId: rack.rackId,
            rackNumber: rack.rackNumber,
            quantity: rack.quantity,
            expectedRackQuantity: current.quantity,
            expectedStockVersion: current.version,
          };
          current.quantity -= rack.quantity;
          current.version += 1;
          return expected;
        });
        pullGroups.push({
          groupKey: `${entry.id}|${variant.stockItemId}`,
          stockItemId: variant.stockItemId,
          itemLabel: formatItemLabel(entryLabels.get(variant.stockItemId)) ?? undefined,
          rows,
        });
      }
    }
    const mutationsByGroup = pullGroups.length > 0
      ? await applyReadyParcelRackOutsInTransaction(user, tx, {
          storeId: store.id,
          referenceLabel: `Ready Parcel ${batch.id}`,
          groups: pullGroups,
        })
      : new Map<string, ReadyParcelRackMutation[]>();
    const rackMutationsByEntry = new Map<string, ReadyParcelRackMutation[]>();
    for (const entry of allPackaged) {
      const allocation = allocationFrom(entry.savedAllocation)!;
      const mutationsForEntry: ReadyParcelRackMutation[] = [];
      for (const variant of allocation.variants) {
        if (variant.allocations.length === 0) continue;
        const groupMutations = mutationsByGroup.get(`${entry.id}|${variant.stockItemId}`);
        if (groupMutations) mutationsForEntry.push(...groupMutations);
      }
      rackMutationsByEntry.set(entry.id, mutationsForEntry);
    }

    const completedAt = new Date();
    const packagedCount = allPackaged.length;
    const skippedCount = entries.filter((entry) => entry.decision === 'SKIPPED').length;
    const completedOrders: ReadyParcelCompletedOrderSnapshot[] = [];
    // Status-history and delivery-log rows are collected here and inserted
    // with createMany after the loop instead of one INSERT per line.
    const lineHistoryRows: Prisma.OrderStatusHistoryCreateManyInput[] = [];
    const orderHistoryRows: Prisma.OrderStatusHistoryCreateManyInput[] = [];
    const deliveryLogRows: Prisma.OrderDeliveryLogCreateManyInput[] = [];
    for (const entry of entries) {
      const frozenOrder = frozenOrders.get(entry.id)!;
      const allocation = entry.decision === 'PACKAGED' ? allocationFrom(entry.savedAllocation) : null;
      // Ready Parcel changes physical rack stock only. The booked inventory
      // ledger movement is recorded later at courier dispatch.
      const movementIds: string[] = [];
      const rackMutations = allocation ? rackMutationsByEntry.get(entry.id) ?? [] : [];
      if (entry.decision === 'PACKAGED') {
        const live = liveOrders.get(entry.id)!;
        const packagedLines = await tx.orderLine.updateMany({
          where: { id: { in: frozenOrder.lines.map((line) => line.id) }, orderId: live.id, status: 'READY_TO_DISPATCH' },
          data: { status: 'PACKAGED' },
        });
        if (packagedLines.count !== frozenOrder.lines.length) throw new VersionConflictError('order lines');
        for (const line of frozenOrder.lines) {
          lineHistoryRows.push({
            orderId: live.id,
            fromStatus: 'READY_TO_DISPATCH',
            toStatus: 'PACKAGED',
            scope: 'LINE',
            orderLineId: line.id,
            quantity: line.quantity,
            reason: `Ready Parcel batch ${batch.id} confirmed`,
            actorId: user.id,
            actorName: user.name,
          });
        }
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
        orderHistoryRows.push({
          orderId: live.id,
          fromStatus: 'READY_TO_DISPATCH',
          toStatus: 'PACKAGED',
          scope: 'ORDER',
          reason: `Ready Parcel batch ${batch.id} confirmed`,
          actorId: user.id,
          actorName: user.name,
        });
        deliveryLogRows.push({ orderId: live.id, event: 'PACKAGED', detail: `Ready Parcel batch ${batch.id} confirmed`, actorId: user.id, actorName: user.name });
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
    if (lineHistoryRows.length > 0) await tx.orderStatusHistory.createMany({ data: lineHistoryRows });
    if (orderHistoryRows.length > 0) await tx.orderStatusHistory.createMany({ data: orderHistoryRows });
    if (deliveryLogRows.length > 0) await tx.orderDeliveryLog.createMany({ data: deliveryLogRows });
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
      detail: { packagedCount, skippedCount, inventoryMovementsPosted: 0, rackOutOnly: true },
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
