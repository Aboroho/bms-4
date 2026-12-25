import 'server-only';
import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { prisma, type Tx } from '@/lib/db';
import { withTransaction } from '@/lib/db-utils';
import { ConflictError, DomainError, ForbiddenError, NotFoundError, ValidationError, VersionConflictError } from '@/lib/errors';
import { reserveIdempotencyKey } from '@/lib/idempotency';
import { recordActivity } from '@/lib/activity';
import { can, hasStoreAccess } from '@/lib/auth/authorize';
import { type SessionUser } from '@/lib/auth/session';


export async function createRack(
  user: SessionUser,
  input: { storeId: string; number: number; idempotencyKey: string },
): Promise<{ id: string; number: number; version: number }> {
  requireRackPermission(user, 'inventory.racks.manage');
  assertRackNumber(input.number);
  assertStoreAccess(user, input.storeId);

  return withTransaction(async (tx) => {
    await reserveMutation(tx, input.idempotencyKey);
    await lockStore(tx, input.storeId, user);
    const occupied = await tx.inventoryRack.findFirst({
      where: { storeId: input.storeId, number: input.number },
      select: { id: true },
    });
    if (occupied) throw new ConflictError(`Rack ${input.number} already exists in this store.`);

    try {
      const rack = await tx.inventoryRack.create({
        data: {
          storeId: input.storeId,
          number: input.number,
          updatedById: user.id,
          updatedByName: user.name,
        },
        select: { id: true, number: true, version: true },
      });
      await recordActivity(tx, user, {
        module: 'inventory.racks',
        action: 'RACK_CREATED',
        entityType: 'InventoryRack',
        entityId: rack.id,
        entityRef: `Rack ${rack.number}`,
        storeId: input.storeId,
        afterData: { number: rack.number },
      });
      await finishMutation(tx, input.idempotencyKey, rack.id);
      return rack;
    } catch (error) {
      if (isUniqueConstraint(error)) throw new ConflictError(`Rack ${input.number} already exists in this store.`);
      throw error;
    }
  });
}

export async function renumberRack(
  user: SessionUser,
  input: { rackId: string; number: number; expectedVersion: number; idempotencyKey: string },
): Promise<{ id: string; number: number; version: number }> {
  requireRackPermission(user, 'inventory.racks.manage');
  assertRackNumber(input.number);

  return withTransaction(async (tx) => {
    await reserveMutation(tx, input.idempotencyKey);
    const rack = await lockRack(tx, input.rackId, user);
    if (rack.version !== input.expectedVersion) throw new VersionConflictError('rack');
    const stockRows = await tx.$queryRaw<Array<{ quantity: number }>>`
      SELECT "quantity" FROM "RackStock" WHERE "rackId" = ${rack.id} AND "quantity" > 0 ORDER BY "stockItemId" FOR UPDATE
    `;
    if (stockRows.length > 0) throw new ConflictError('Only empty racks can be renumbered. Remove or relocate every item first.');

    if (rack.number === input.number) {
      await finishMutation(tx, input.idempotencyKey, rack.id);
      return rack;
    }
    const occupied = await tx.inventoryRack.findFirst({
      where: { storeId: rack.storeId, number: input.number, id: { not: rack.id } },
      select: { id: true },
    });
    if (occupied) throw new ConflictError(`Rack ${input.number} is already in use in this store.`);

    try {
      const updated = await tx.inventoryRack.updateMany({
        where: { id: rack.id, version: input.expectedVersion },
        data: {
          number: input.number,
          updatedById: user.id,
          updatedByName: user.name,
          version: { increment: 1 },
        },
      });
      if (updated.count !== 1) throw new VersionConflictError('rack');
      await recordActivity(tx, user, {
        module: 'inventory.racks',
        action: 'RACK_RENUMBERED',
        entityType: 'InventoryRack',
        entityId: rack.id,
        entityRef: `Rack ${input.number}`,
        storeId: rack.storeId,
        beforeData: { number: rack.number },
        afterData: { number: input.number },
      });
      await finishMutation(tx, input.idempotencyKey, rack.id);
      return { id: rack.id, number: input.number, version: rack.version + 1 };
    } catch (error) {
      if (isUniqueConstraint(error)) throw new ConflictError(`Rack ${input.number} is already in use in this store.`);
      throw error;
    }
  });
}

export async function deleteRack(
  user: SessionUser,
  input: { rackId: string; expectedVersion: number; idempotencyKey: string },
): Promise<{ id: string }> {
  requireRackPermission(user, 'inventory.racks.manage');

  return withTransaction(async (tx) => {
    await reserveMutation(tx, input.idempotencyKey);
    const rack = await lockRack(tx, input.rackId, user);
    if (rack.version !== input.expectedVersion) throw new VersionConflictError('rack');

    const rows = await tx.$queryRaw<Array<{ quantity: number }>>`
      SELECT "quantity" FROM "RackStock" WHERE "rackId" = ${rack.id} ORDER BY "stockItemId" FOR UPDATE
    `;
    if (rows.some((row) => row.quantity !== 0)) {
      throw new ConflictError('This rack still contains stock. Remove or relocate every item before deleting it.');
    }
    // Zero rows may be retained for optimistic concurrency while the rack exists;
    // remove them explicitly so rack deletion does not depend on FK cascades.
    await tx.rackStock.deleteMany({ where: { rackId: rack.id } });
    const deleted = await tx.inventoryRack.deleteMany({ where: { id: rack.id, version: input.expectedVersion } });
    if (deleted.count !== 1) throw new VersionConflictError('rack');
    await recordActivity(tx, user, {
      module: 'inventory.racks',
      action: 'RACK_DELETED',
      entityType: 'InventoryRack',
      entityId: rack.id,
      entityRef: `Rack ${rack.number}`,
      storeId: rack.storeId,
      beforeData: { number: rack.number },
    });
    await finishMutation(tx, input.idempotencyKey, rack.id);
    return { id: rack.id };
  });
}

/** Completes one pending put-away or pull-out task without changing inventory buckets. */
export async function applyRackTask(
  user: SessionUser,
  input: {
    rackId: string;
    stockItemId: string;
    task: 'IN' | 'OUT';
    quantity: number;
    expectedStockVersion?: number;
    expectedPendingVersion: number;
    idempotencyKey: string;
  },
): Promise<{ rackId: string; stockItemId: string; task: 'IN' | 'OUT'; quantity: number; pendingVersion: number; pendingRemaining: number }> {
  requireRackPermission(user, input.task === 'IN' ? 'inventory.racks.in' : 'inventory.racks.out');
  assertQuantity(input.quantity, false);
  if (input.task === 'OUT' && input.expectedStockVersion === undefined) {
    throw new ValidationError('A rack stock version is required before removing stock. Refresh the pending task and try again.');
  }

  return withTransaction(async (tx) => {
    await reserveMutation(tx, input.idempotencyKey);
    const rack = await lockRack(tx, input.rackId, user);
    await requireStockItem(tx, input.stockItemId);
    const pending = await lockRackPending(tx, rack.storeId, input.stockItemId);
    const stock = await lockRackStock(tx, rack.id, input.stockItemId);
    if (input.expectedStockVersion !== undefined && stock.version !== input.expectedStockVersion) throw new VersionConflictError('rack stock');
    if (pending.version !== input.expectedPendingVersion) throw new VersionConflictError('pending rack task');

    const pendingQuantity = input.task === 'IN' ? pending.pendingIn : pending.pendingOut;
    if (pendingQuantity < input.quantity) {
      throw new ConflictError(`Only ${pendingQuantity} units are currently pending rack-${input.task.toLowerCase()}. Refresh and try again.`);
    }
    if (input.task === 'OUT' && stock.quantity < input.quantity) {
      throw new ConflictError(`This rack contains only ${stock.quantity} units of the selected item.`);
    }
    const nextStockQuantity = input.task === 'IN' ? stock.quantity + input.quantity : stock.quantity - input.quantity;
    assertQuantity(nextStockQuantity);

    const stockUpdated = await tx.rackStock.updateMany({
      where: {
        id: stock.id,
        version: stock.version,
        ...(input.task === 'OUT' ? { quantity: { gte: input.quantity } } : {}),
      },
      data: { quantity: nextStockQuantity, version: { increment: 1 }, updatedAt: new Date() },
    });
    if (stockUpdated.count !== 1) throw new VersionConflictError('rack stock');

    const pendingUpdated = await tx.rackPending.updateMany({
      where: {
        id: pending.id,
        version: input.expectedPendingVersion,
        ...(input.task === 'IN' ? { pendingIn: { gte: input.quantity } } : { pendingOut: { gte: input.quantity } }),
      },
      data: {
        ...(input.task === 'IN' ? { pendingIn: { decrement: input.quantity } } : { pendingOut: { decrement: input.quantity } }),
        version: { increment: 1 },
        updatedAt: new Date(),
      },
    });
    if (pendingUpdated.count !== 1) throw new VersionConflictError('pending rack task');

    await touchRack(tx, rack.id, user);
    await recordActivity(tx, user, {
      module: 'inventory.racks',
      action: input.task === 'IN' ? 'RACK_IN_COMPLETED' : 'RACK_OUT_COMPLETED',
      entityType: 'InventoryRack',
      entityId: rack.id,
      entityRef: `Rack ${rack.number}`,
      storeId: rack.storeId,
    });
    await finishMutation(tx, input.idempotencyKey, rack.id);
    return {
      rackId: rack.id,
      stockItemId: input.stockItemId,
      task: input.task,
      quantity: input.quantity,
      pendingVersion: pending.version + 1,
      pendingRemaining: pendingQuantity - input.quantity,
    };
  });
}

export type RackOutPlanSnapshotRow = {
  rackId: string;
  quantity: number;
  expectedRackQuantity: number;
  expectedStockVersion: number;
};

export type RackOutPlanInput = {
  storeId: string;
  stockItemId: string;
  expectedPendingVersion: number;
  expectedPendingOut: number;
  rows: RackOutPlanSnapshotRow[];
  idempotencyKey?: string;
};

export type RackOutPlanResult = {
  stockItemId: string;
  applied: number;
  pendingOutRemaining: number;
  rackMutations: Array<{
    rackId: string;
    rackNumber: number;
    rackStockId: string;
    quantity: number;
    beforeQuantity: number;
    afterQuantity: number;
    beforeVersion: number;
    afterVersion: number;
  }>;
};

/** Applies a previously-created plan inside the caller's transaction. */
export async function applyRackOutPlanInTransaction(
  user: SessionUser,
  tx: Tx,
  input: RackOutPlanInput,
  options: { activityAction?: string; requireNoPendingIn?: boolean } = {},
): Promise<RackOutPlanResult> {
  requireRackPermission(user, 'inventory.racks.out');
  assertQuantity(input.expectedPendingOut);
  if (input.rows.length === 0) throw new ValidationError('There is no rack stock in this plan to remove.');
  const rackIds = input.rows.map((row) => row.rackId);
  if (new Set(rackIds).size !== rackIds.length) throw new ValidationError('A rack can appear only once in a pick plan.');
  for (const row of input.rows) {
    assertQuantity(row.quantity, false);
    assertQuantity(row.expectedRackQuantity);
    if (!Number.isSafeInteger(row.expectedStockVersion) || row.expectedStockVersion < 0) {
      throw new ValidationError('The rack pick plan is invalid. Refresh and generate it again.');
    }
  }
  const applied = input.rows.reduce((sum, row) => sum + row.quantity, 0);
  if (applied > input.expectedPendingOut) throw new ValidationError('The pick plan exceeds the pending rack-out quantity.');

  await lockStore(tx, input.storeId, user);
  const pending = await lockRackPending(tx, input.storeId, input.stockItemId);
  if (
    pending.version !== input.expectedPendingVersion || pending.pendingOut !== input.expectedPendingOut ||
    (options.requireNoPendingIn && pending.pendingIn !== 0)
  ) {
    throw new ConflictError('Pending rack work changed after this pick was saved. Refresh and resolve the pending movement first.');
  }
  const lockedRacks = await tx.$queryRaw<LockedRack[]>`
    SELECT "id", "storeId", "number", "version" FROM "InventoryRack"
    WHERE "storeId" = ${input.storeId} AND "id" IN (${Prisma.join(rackIds)})
    ORDER BY "id" FOR UPDATE
  `;
  if (lockedRacks.length !== rackIds.length) {
    throw new ConflictError('A rack in this pick is no longer in the selected store. Refresh and try again.');
  }
  const racksById = new Map(lockedRacks.map((rack) => [rack.id, rack]));
  const stocks = new Map<string, LockedRackStock>();
  for (const rackId of [...rackIds].sort()) {
    stocks.set(rackId, await lockRackStock(tx, rackId, input.stockItemId));
  }
  for (const row of input.rows) {
    const stock = stocks.get(row.rackId)!;
    if (stock.version !== row.expectedStockVersion || stock.quantity !== row.expectedRackQuantity) {
      throw new ConflictError('Rack stock changed after this pick was saved. Nothing was removed; refresh the batch and try again.');
    }
    if (stock.quantity < row.quantity) {
      throw new ConflictError(`Rack ${racksById.get(row.rackId)!.number} no longer has enough stock for this pick. Nothing was removed.`);
    }
  }

  // Validate the entire fixed plan before making any write, then execute it in
  // the saved order. No per-row re-sorting or allocation recalculation occurs.
  const now = new Date();
  for (const row of input.rows) {
    const stock = stocks.get(row.rackId)!;
    const updated = await tx.rackStock.updateMany({
      where: { id: stock.id, version: row.expectedStockVersion, quantity: row.expectedRackQuantity },
      data: { quantity: { decrement: row.quantity }, version: { increment: 1 }, updatedAt: now },
    });
    if (updated.count !== 1) throw new VersionConflictError('rack stock');
  }
  const pendingUpdated = await tx.rackPending.updateMany({
    where: { id: pending.id, version: input.expectedPendingVersion, pendingOut: { gte: applied }, ...(options.requireNoPendingIn ? { pendingIn: 0 } : {}) },
    data: { pendingOut: { decrement: applied }, version: { increment: 1 }, updatedAt: now },
  });
  if (pendingUpdated.count !== 1) throw new VersionConflictError('pending rack task');
  for (const rackId of [...rackIds].sort()) await touchRack(tx, rackId, user);
  const rackMutations = input.rows.map((row) => {
    const stock = stocks.get(row.rackId)!;
    const rack = racksById.get(row.rackId)!;
    return {
      rackId: row.rackId,
      rackNumber: rack.number,
      rackStockId: stock.id,
      quantity: row.quantity,
      beforeQuantity: stock.quantity,
      afterQuantity: stock.quantity - row.quantity,
      beforeVersion: stock.version,
      afterVersion: stock.version + 1,
    };
  });
  await recordActivity(tx, user, {
    module: 'inventory.racks',
    action: options.activityAction ?? 'RACK_OUT_PLAN_COMPLETED',
    entityType: 'RackStock',
    entityId: input.stockItemId,
    entityRef: `Rack out ${applied} units`,
    storeId: input.storeId,
    afterData: { applied, racks: rackMutations.map((row) => ({ rackId: row.rackId, quantity: row.quantity })) },
  });
  return { stockItemId: input.stockItemId, applied, pendingOutRemaining: pending.pendingOut - applied, rackMutations };
}

/**
 * Ready Parcel performs an actual rack pull without changing the booked stock
 * ledger or creating a pending rack-out task. The saved allocation is checked
 * against live physical quantities under the same store/rack/stock locks used by
 * manual rack operations. Existing pending work still blocks the pull.
 */
export async function applyReadyParcelRackOutInTransaction(
  user: SessionUser,
  tx: Tx,
  input: {
    storeId: string;
    stockItemId: string;
    rows: Array<{
      rackId: string;
      rackNumber: number;
      quantity: number;
      expectedRackQuantity: number;
      expectedStockVersion: number;
    }>;
    referenceLabel: string;
    /** Product name and SKU used in staff-facing messages — never the ID. */
    itemLabel?: string;
  },
): Promise<{
  stockItemId: string;
  applied: number;
  rackMutations: Array<{
    rackId: string;
    rackNumber: number;
    stockItemId: string;
    rackStockId: string;
    quantity: number;
    beforeQuantity: number;
    afterQuantity: number;
    beforeVersion: number;
    afterVersion: number;
  }>;
}> {
  requireRackPermission(user, 'inventory.racks.out');
  const itemName = input.itemLabel ?? 'this product';
  if (input.rows.length === 0) throw new ValidationError('There is no rack stock in this Ready Parcel allocation to remove.');
  const rackIds = input.rows.map((row) => row.rackId);
  if (new Set(rackIds).size !== rackIds.length) throw new ValidationError('A rack can appear only once in a Ready Parcel allocation.');
  for (const row of input.rows) {
    assertQuantity(row.quantity, false);
    assertQuantity(row.expectedRackQuantity);
    assertRackNumber(row.rackNumber);
    if (!Number.isSafeInteger(row.expectedStockVersion) || row.expectedStockVersion < 0) {
      throw new ValidationError('The Ready Parcel rack allocation is invalid. Refresh and retry.');
    }
  }

  await lockStore(tx, input.storeId, user);
  const pending = await lockRackPending(tx, input.storeId, input.stockItemId);
  if (pending.pendingIn !== 0 || pending.pendingOut !== 0) {
    throw new ConflictError(`Complete the pending rack work for ${itemName} before packaging this product. Nothing was removed.`);
  }
  const lockedRacks = await tx.$queryRaw<LockedRack[]>`
    SELECT "id", "storeId", "number", "version" FROM "InventoryRack"
    WHERE "storeId" = ${input.storeId} AND "id" IN (${Prisma.join(rackIds)})
    ORDER BY "id" FOR UPDATE
  `;
  if (lockedRacks.length !== rackIds.length) {
    throw new ConflictError('A rack in this Ready Parcel allocation is no longer in the selected store. Nothing was removed.');
  }
  const racksById = new Map(lockedRacks.map((rack) => [rack.id, rack]));
  const stocks = new Map<string, LockedRackStock>();
  for (const rackId of [...rackIds].sort()) {
    stocks.set(rackId, await lockRackStock(tx, rackId, input.stockItemId));
  }
  for (const row of input.rows) {
    const rack = racksById.get(row.rackId)!;
    const stock = stocks.get(row.rackId)!;
    if (rack.number !== row.rackNumber) {
      throw new ConflictError(`Rack ${row.rackNumber} was renumbered. Review the allocation again. Nothing was removed.`);
    }
    if (stock.version !== row.expectedStockVersion || stock.quantity !== row.expectedRackQuantity) {
      throw new ConflictError(`Rack quantity changed. Review the allocation again. Nothing was removed.`);
    }
    if (stock.quantity < row.quantity) {
      throw new ConflictError(`Not enough stock is available in Rack ${rack.number} for ${itemName}. Nothing was removed.`);
    }
  }

  const now = new Date();
  for (const row of input.rows) {
    const stock = stocks.get(row.rackId)!;
    const updated = await tx.rackStock.updateMany({
      where: { id: stock.id, version: row.expectedStockVersion, quantity: row.expectedRackQuantity },
      data: { quantity: { decrement: row.quantity }, version: { increment: 1 }, updatedAt: now },
    });
    if (updated.count !== 1) throw new VersionConflictError('rack stock');
  }
  for (const rackId of [...rackIds].sort()) await touchRack(tx, rackId, user);
  const rackMutations = input.rows.map((row) => {
    const stock = stocks.get(row.rackId)!;
    const rack = racksById.get(row.rackId)!;
    return {
      rackId: row.rackId,
      rackNumber: rack.number,
      stockItemId: input.stockItemId,
      rackStockId: stock.id,
      quantity: row.quantity,
      beforeQuantity: stock.quantity,
      afterQuantity: stock.quantity - row.quantity,
      beforeVersion: stock.version,
      afterVersion: stock.version + 1,
    };
  });
  const applied = input.rows.reduce((sum, row) => sum + row.quantity, 0);
  await recordActivity(tx, user, {
    module: 'inventory.racks',
    action: 'READY_PARCEL_RACK_OUT',
    entityType: 'RackStock',
    entityId: input.stockItemId,
    entityRef: `${input.referenceLabel} · rack out ${applied} units`,
    storeId: input.storeId,
    afterData: { applied, racks: rackMutations.map((row) => ({ rackId: row.rackId, quantity: row.quantity })) },
  });
  return { stockItemId: input.stockItemId, applied, rackMutations };
}

export type ReadyParcelRackPullRow = {
  rackId: string;
  rackNumber: number;
  quantity: number;
  expectedRackQuantity: number;
  expectedStockVersion: number;
};

export type ReadyParcelRackPullGroup = {
  /** Caller correlation key (one batch entry + stock item); results key back by it. */
  groupKey: string;
  stockItemId: string;
  /** Product name and SKU for staff-facing messages — never the ID. */
  itemLabel?: string;
  rows: ReadyParcelRackPullRow[];
};

export type ReadyParcelRackMutation = {
  rackId: string;
  rackNumber: number;
  stockItemId: string;
  rackStockId: string;
  quantity: number;
  beforeQuantity: number;
  afterQuantity: number;
  beforeVersion: number;
  afterVersion: number;
};

/**
 * Batched Ready Parcel rack-out: many entry/variant pulls applied as one
 * transaction-scoped operation instead of one locked round trip per pull.
 *
 * Semantics are the sequential single-pull ones (`applyReadyParcelRackOutInTransaction`),
 * preserved exactly:
 *
 * - rows are validated in group order against a running (quantity, version)
 *   chain per (rackId, stockItemId), so every pull sees precisely the state
 *   the previous pullaway left — same conflict messages, same order;
 * - pending rack work still blocks each pulled item;
 * - the physical write is ONE aggregate update per (stockItemId, rackId):
 *   quantity decrements by the summed pull and version increments by the
 *   number of slices, so final quantities and versions are identical to the
 *   sequential application, and each slice's recorded before/after values
 *   remain literally true along the chain;
 * - each touched rack is stamped once, its version incremented by the number
 *   of slices that touched it (again the sequential total);
 * - one READY_PARCEL_RACK_OUT activity per group, with the same payload.
 *
 * Locks are taken once per distinct row set in deterministic order (store,
 * then pendings by stock item, rack stocks by (rackId, stockItemId), racks by
 * id) — independent of group order — so concurrent transactions cannot
 * deadlock by interleaving differently.
 */
export async function applyReadyParcelRackOutsInTransaction(
  user: SessionUser,
  tx: Tx,
  input: {
    storeId: string;
    referenceLabel: string;
    groups: ReadyParcelRackPullGroup[];
  },
): Promise<Map<string, ReadyParcelRackMutation[]>> {
  requireRackPermission(user, 'inventory.racks.out');
  const resultByGroup = new Map<string, ReadyParcelRackMutation[]>();
  if (input.groups.length === 0) return resultByGroup;

  for (const group of input.groups) {
    if (group.rows.length === 0) throw new ValidationError('There is no rack stock in this Ready Parcel allocation to remove.');
    const rackIds = group.rows.map((row) => row.rackId);
    if (new Set(rackIds).size !== rackIds.length) throw new ValidationError('A rack can appear only once in a Ready Parcel allocation.');
    for (const row of group.rows) {
      assertQuantity(row.quantity, false);
      assertQuantity(row.expectedRackQuantity);
      assertRackNumber(row.rackNumber);
      if (!Number.isSafeInteger(row.expectedStockVersion) || row.expectedStockVersion < 0) {
        throw new ValidationError('The Ready Parcel rack allocation is invalid. Refresh and retry.');
      }
    }
  }

  await lockStore(tx, input.storeId, user);
  const now = new Date();

  // Pending rows: ensure + lock every distinct stock item in one round trip.
  const stockItemIds = [...new Set(input.groups.map((group) => group.stockItemId))].sort();
  await tx.$executeRaw`
    INSERT INTO "RackPending" ("id", "storeId", "stockItemId", "pendingIn", "pendingOut", "version", "createdAt", "updatedAt")
    VALUES ${Prisma.join(stockItemIds.map((stockItemId) => Prisma.sql`(${randomUUID().replace(/-/g, '')}, ${input.storeId}, ${stockItemId}, 0, 0, 0, CURRENT_TIMESTAMP(3), CURRENT_TIMESTAMP(3))`))}
    ON CONFLICT ("storeId", "stockItemId") DO NOTHING
  `;
  const pendings = await tx.$queryRaw<Array<{ stockItemId: string; pendingIn: number; pendingOut: number }>>`
    SELECT "stockItemId", "pendingIn", "pendingOut" FROM "RackPending"
    WHERE "storeId" = ${input.storeId} AND "stockItemId" IN (${Prisma.join(stockItemIds)})
    ORDER BY "stockItemId" ASC
    FOR UPDATE
  `;
  const labelByStockItem = new Map<string, string>();
  for (const group of input.groups) {
    if (!labelByStockItem.has(group.stockItemId)) labelByStockItem.set(group.stockItemId, group.itemLabel ?? 'this product');
  }
  for (const pending of pendings) {
    if (pending.pendingIn !== 0 || pending.pendingOut !== 0) {
      throw new ConflictError(`Complete the pending rack work for ${labelByStockItem.get(pending.stockItemId)} before packaging this product. Nothing was removed.`);
    }
  }

  // Rack stock rows: ensure + lock every distinct pair in deterministic order.
  const pairKeyOf = (rackId: string, stockItemId: string) => `${rackId}:${stockItemId}`;
  const pairSet = new Map<string, { rackId: string; stockItemId: string }>();
  for (const group of input.groups) {
    for (const row of group.rows) pairSet.set(pairKeyOf(row.rackId, group.stockItemId), { rackId: row.rackId, stockItemId: group.stockItemId });
  }
  const pairs = [...pairSet.values()].sort((a, b) => a.rackId.localeCompare(b.rackId) || a.stockItemId.localeCompare(b.stockItemId));
  await tx.$executeRaw`
    INSERT INTO "RackStock" ("id", "rackId", "stockItemId", "quantity", "version", "createdAt", "updatedAt")
    VALUES ${Prisma.join(pairs.map((pair) => Prisma.sql`(${randomUUID().replace(/-/g, '')}, ${pair.rackId}, ${pair.stockItemId}, 0, 0, CURRENT_TIMESTAMP(3), CURRENT_TIMESTAMP(3))`))}
    ON CONFLICT ("rackId", "stockItemId") DO NOTHING
  `;
  const stockRows = await tx.$queryRaw<Array<{ id: string; rackId: string; stockItemId: string; quantity: number; version: number }>>`
    SELECT "id", "rackId", "stockItemId", "quantity", "version" FROM "RackStock"
    WHERE ("rackId", "stockItemId") IN (${Prisma.join(pairs.map((pair) => Prisma.sql`(${pair.rackId}, ${pair.stockItemId})`))})
    ORDER BY "rackId" ASC, "stockItemId" ASC
    FOR UPDATE
  `;
  const stockByPair = new Map(stockRows.map((row) => [pairKeyOf(row.rackId, row.stockItemId), row]));

  // Racks: one deterministic lock for every distinct rack, store-scoped.
  const rackIds = [...new Set(input.groups.flatMap((group) => group.rows.map((row) => row.rackId)))].sort();
  const lockedRacks = await tx.$queryRaw<LockedRack[]>`
    SELECT "id", "storeId", "number", "version" FROM "InventoryRack"
    WHERE "storeId" = ${input.storeId} AND "id" IN (${Prisma.join(rackIds)})
    ORDER BY "id" ASC
    FOR UPDATE
  `;
  if (lockedRacks.length !== rackIds.length) {
    throw new ConflictError('A rack in this Ready Parcel allocation is no longer in the selected store. Nothing was removed.');
  }
  const racksById = new Map(lockedRacks.map((rack) => [rack.id, rack]));

  // Sequential validation in group order against running pair state.
  const running = new Map<string, { quantity: number; version: number }>();
  for (const pair of pairs) {
    const stock = stockByPair.get(pairKeyOf(pair.rackId, pair.stockItemId))!;
    running.set(pairKeyOf(pair.rackId, pair.stockItemId), { quantity: stock.quantity, version: stock.version });
  }
  const aggregates = new Map<string, { totalQuantity: number; sliceCount: number }>();
  const touchesByRack = new Map<string, number>();
  for (const group of input.groups) {
    const itemName = group.itemLabel ?? 'this product';
    const mutations: ReadyParcelRackMutation[] = [];
    for (const row of group.rows) {
      const key = pairKeyOf(row.rackId, group.stockItemId);
      const rack = racksById.get(row.rackId)!;
      const stock = stockByPair.get(key)!;
      const run = running.get(key)!;
      if (rack.number !== row.rackNumber) {
        throw new ConflictError(`Rack ${row.rackNumber} was renumbered. Review the allocation again. Nothing was removed.`);
      }
      if (row.expectedStockVersion !== run.version || row.expectedRackQuantity !== run.quantity) {
        throw new ConflictError('Rack quantity changed. Review the allocation again. Nothing was removed.');
      }
      if (run.quantity < row.quantity) {
        throw new ConflictError(`Not enough stock is available in Rack ${rack.number} for ${itemName}. Nothing was removed.`);
      }
      const beforeQuantity = run.quantity;
      const beforeVersion = run.version;
      run.quantity -= row.quantity;
      run.version += 1;
      mutations.push({
        rackId: row.rackId,
        rackNumber: rack.number,
        stockItemId: group.stockItemId,
        rackStockId: stock.id,
        quantity: row.quantity,
        beforeQuantity,
        afterQuantity: run.quantity,
        beforeVersion,
        afterVersion: run.version,
      });
      const aggregate = aggregates.get(key) ?? { totalQuantity: 0, sliceCount: 0 };
      aggregate.totalQuantity += row.quantity;
      aggregate.sliceCount += 1;
      aggregates.set(key, aggregate);
      touchesByRack.set(row.rackId, (touchesByRack.get(row.rackId) ?? 0) + 1);
    }
    resultByGroup.set(group.groupKey, mutations);
  }

  // One aggregate update per (stockItemId, rackId), optimistic-guarded.
  for (const pair of pairs) {
    const key = pairKeyOf(pair.rackId, pair.stockItemId);
    const stock = stockByPair.get(key)!;
    const aggregate = aggregates.get(key)!;
    const updated = await tx.rackStock.updateMany({
      where: { id: stock.id, version: stock.version, quantity: stock.quantity },
      data: { quantity: { decrement: aggregate.totalQuantity }, version: { increment: aggregate.sliceCount }, updatedAt: now },
    });
    if (updated.count !== 1) throw new VersionConflictError('rack stock');
  }
  for (const rackId of [...touchesByRack.keys()].sort()) {
    await tx.inventoryRack.update({
      where: { id: rackId },
      data: {
        updatedById: user.id,
        updatedByName: user.name,
        version: { increment: touchesByRack.get(rackId)! },
      },
    });
  }
  for (const group of input.groups) {
    const mutations = resultByGroup.get(group.groupKey)!;
    const applied = mutations.reduce((sum, mutation) => sum + mutation.quantity, 0);
    await recordActivity(tx, user, {
      module: 'inventory.racks',
      action: 'READY_PARCEL_RACK_OUT',
      entityType: 'RackStock',
      entityId: group.stockItemId,
      entityRef: `${input.referenceLabel} · rack out ${applied} units`,
      storeId: input.storeId,
      afterData: { applied, racks: mutations.map((mutation) => ({ rackId: mutation.rackId, quantity: mutation.quantity })) },
    });
  }
  return resultByGroup;
}

/** Applies a previously-created Default out plan as one indivisible rack operation. */
export async function applyRackOutPlan(
  user: SessionUser,
  input: RackOutPlanInput & { idempotencyKey: string },
): Promise<RackOutPlanResult> {
  return withTransaction(async (tx) => {
    await reserveMutation(tx, input.idempotencyKey);
    const result = await applyRackOutPlanInTransaction(user, tx, input);
    await finishMutation(tx, input.idempotencyKey!, input.stockItemId);
    return result;
  });
}

export type RackTransferMove = {
  stockItemId: string;
  fromRackId: string;
  toRackId: string;
  quantity: number;
  expectedRackAQuantity: number;
  expectedRackAVersion: number;
  expectedRackBQuantity: number;
  expectedRackBVersion: number;
};

/** Moves a set of net rack-to-rack quantities under one store lock and transaction. */
export async function transferRackStock(
  user: SessionUser,
  input: {
    storeId: string;
    rackAId: string;
    rackBId: string;
    moves: RackTransferMove[];
    idempotencyKey: string;
  },
): Promise<{ movedVariants: number; movedUnits: number }> {
  requireRackPermission(user, 'inventory.racks.transfer');
  if (input.rackAId === input.rackBId) throw new ValidationError('Choose two different racks.');
  if (input.moves.length === 0) throw new ValidationError('Stage at least one rack move before saving.');
  const seen = new Set<string>();
  for (const move of input.moves) {
    assertQuantity(move.quantity, false);
    assertQuantity(move.expectedRackAQuantity);
    assertQuantity(move.expectedRackBQuantity);
    if (![move.expectedRackAVersion, move.expectedRackBVersion].every((version) => Number.isSafeInteger(version) && version >= 0)) {
      throw new ValidationError('A rack transfer snapshot is invalid. Refresh the page and stage the move again.');
    }
    if (seen.has(move.stockItemId)) throw new ValidationError('Each variant must have one net move.');
    seen.add(move.stockItemId);
    const isForward = move.fromRackId === input.rackAId && move.toRackId === input.rackBId;
    const isReverse = move.fromRackId === input.rackBId && move.toRackId === input.rackAId;
    if (!isForward && !isReverse) throw new ValidationError('Every move must be between the two selected racks.');
  }

  return withTransaction(async (tx) => {
    await reserveMutation(tx, input.idempotencyKey);
    await lockStore(tx, input.storeId, user);
    const rackIds = [input.rackAId, input.rackBId].sort();
    const racks = await tx.$queryRaw<LockedRack[]>`
      SELECT "id", "storeId", "number", "version" FROM "InventoryRack"
      WHERE "storeId" = ${input.storeId} AND "id" IN (${Prisma.join(rackIds)})
      ORDER BY "id" FOR UPDATE
    `;
    if (racks.length !== 2) throw new ConflictError('Both racks must belong to the selected store. Refresh the page and try again.');

    const lockedStocks = new Map<string, LockedRackStock>();
    for (const move of [...input.moves].sort((left, right) => left.stockItemId.localeCompare(right.stockItemId))) {
      await requireStockItem(tx, move.stockItemId);
      for (const rackId of [move.fromRackId, move.toRackId].sort()) {
        const key = `${rackId}:${move.stockItemId}`;
        if (!lockedStocks.has(key)) lockedStocks.set(key, await lockRackStock(tx, rackId, move.stockItemId));
      }
    }

    for (const move of input.moves) {
      const rackAStock = lockedStocks.get(`${input.rackAId}:${move.stockItemId}`)!;
      const rackBStock = lockedStocks.get(`${input.rackBId}:${move.stockItemId}`)!;
      if (
        rackAStock.quantity !== move.expectedRackAQuantity || rackAStock.version !== move.expectedRackAVersion ||
        rackBStock.quantity !== move.expectedRackBQuantity || rackBStock.version !== move.expectedRackBVersion
      ) {
        throw new ConflictError('Rack quantity changed after this transfer was staged. Nothing was moved — refresh the quantities and stage it again.');
      }
      const source = lockedStocks.get(`${move.fromRackId}:${move.stockItemId}`)!;
      if (source.quantity < move.quantity) {
        throw new ConflictError(`Only ${source.quantity} unit(s) remain in the source rack. Nothing was moved — refresh the page.`);
      }
      const destination = lockedStocks.get(`${move.toRackId}:${move.stockItemId}`)!;
      assertQuantity(destination.quantity + move.quantity);
    }

    for (const move of input.moves) {
      const source = lockedStocks.get(`${move.fromRackId}:${move.stockItemId}`)!;
      const destination = lockedStocks.get(`${move.toRackId}:${move.stockItemId}`)!;
      const sourceUpdated = await tx.rackStock.updateMany({
        where: { id: source.id, version: source.version, quantity: { gte: move.quantity } },
        data: { quantity: { decrement: move.quantity }, version: { increment: 1 }, updatedAt: new Date() },
      });
      const destinationUpdated = await tx.rackStock.updateMany({
        where: { id: destination.id, version: destination.version },
        data: { quantity: { increment: move.quantity }, version: { increment: 1 }, updatedAt: new Date() },
      });
      if (sourceUpdated.count !== 1 || destinationUpdated.count !== 1) throw new VersionConflictError('rack stock');
      // Reflect earlier moves if input contains distinct variants; each RackStock
      // key is unique and every variant is represented once in a net move.
    }

    await touchRack(tx, input.rackAId, user);
    await touchRack(tx, input.rackBId, user);
    const movedUnits = input.moves.reduce((sum, move) => sum + move.quantity, 0);
    await recordActivity(tx, user, {
      module: 'inventory.racks',
      action: 'RACK_TRANSFER_COMPLETED',
      entityType: 'InventoryRack',
      entityId: input.rackAId,
      entityRef: `${movedUnits} units between racks`,
      storeId: input.storeId,
      afterData: { rackAId: input.rackAId, rackBId: input.rackBId, moves: input.moves },
    });
    await finishMutation(tx, input.idempotencyKey, input.rackAId);
    return { movedVariants: input.moves.length, movedUnits };
  });
}

const RACK_MUTATION_SCOPE = 'inventory.racks.mutate';

const MAX_STORED_QUANTITY = 2_147_483_647;

type LockedRack = { id: string; storeId: string; number: number; version: number };

type LockedRackStock = { id: string; quantity: number; version: number };

type LockedRackPending = { id: string; pendingIn: number; pendingOut: number; version: number };

type RackPermission = 'inventory.racks.manage' | 'inventory.racks.in' | 'inventory.racks.out' | 'inventory.racks.transfer';

function requireRackPermission(user: SessionUser, permission: RackPermission): void {
  if (!user.isSuperAdmin && !can(user, permission)) {
    throw new ForbiddenError(`You need the "${permission}" permission to perform this rack operation.`);
  }
}

function assertRackNumber(number: number): void {
  if (!Number.isSafeInteger(number) || number < 1 || number > MAX_STORED_QUANTITY) {
    throw new ValidationError('Rack numbers must be positive whole numbers without leading zeroes.');
  }
}

function assertQuantity(quantity: number, allowZero = true): void {
  if (!Number.isSafeInteger(quantity) || quantity < (allowZero ? 0 : 1) || quantity > MAX_STORED_QUANTITY) {
    throw new ValidationError(allowZero ? 'Rack quantities must be non-negative whole numbers.' : 'Choose a positive whole quantity.');
  }
}

function assertStoreAccess(user: SessionUser, storeId: string): void {
  if (!hasStoreAccess(user, storeId)) throw new ForbiddenError('You do not have access to that store.');
}

async function reserveMutation(tx: Tx, key: string): Promise<void> {
  if (!key) throw new ValidationError('A request idempotency key is required.');
  await reserveIdempotencyKey(tx, key, RACK_MUTATION_SCOPE);
}

async function finishMutation(tx: Tx, key: string, resultRef: string): Promise<void> {
  await tx.idempotencyKey.updateMany({
    where: { key, scope: RACK_MUTATION_SCOPE },
    data: { resultRef: resultRef.slice(0, 60) },
  });
}

async function lockStore(tx: Tx, storeId: string, user: SessionUser): Promise<void> {
  const rows = await tx.$queryRaw<Array<{ id: string; isActive: boolean }>>`
    SELECT "id", "isActive" FROM "Store" WHERE "id" = ${storeId} FOR UPDATE
  `;
  const store = rows[0];
  if (!store) throw new NotFoundError('Store');
  assertStoreAccess(user, store.id);
  if (!store.isActive) throw new DomainError('The selected store is inactive.', 'INACTIVE_STORE');
}

/** Locks the store before its rack, serializing changes across racks in one store. */
async function lockRack(tx: Tx, rackId: string, user: SessionUser): Promise<LockedRack> {
  const reference = await tx.inventoryRack.findUnique({ where: { id: rackId }, select: { storeId: true } });
  if (!reference) throw new NotFoundError('Rack');
  await lockStore(tx, reference.storeId, user);
  const rows = await tx.$queryRaw<LockedRack[]>`
    SELECT "id", "storeId", "number", "version" FROM "InventoryRack" WHERE "id" = ${rackId} FOR UPDATE
  `;
  const rack = rows[0];
  if (!rack) throw new NotFoundError('Rack');
  return rack;
}

async function lockRackStock(tx: Tx, rackId: string, stockItemId: string): Promise<LockedRackStock> {
  await tx.$executeRaw`
    INSERT INTO "RackStock" ("id", "rackId", "stockItemId", "quantity", "version", "createdAt", "updatedAt")
    VALUES (${randomUUID().replace(/-/g, '')}, ${rackId}, ${stockItemId}, 0, 0, CURRENT_TIMESTAMP(3), CURRENT_TIMESTAMP(3))
    ON CONFLICT ("rackId", "stockItemId") DO NOTHING
  `;
  const rows = await tx.$queryRaw<LockedRackStock[]>`
    SELECT "id", "quantity", "version" FROM "RackStock"
    WHERE "rackId" = ${rackId} AND "stockItemId" = ${stockItemId}
    FOR UPDATE
  `;
  if (!rows[0]) throw new DomainError('The rack stock row could not be locked. Please retry.', 'RACK_STOCK_LOCK');
  return rows[0];
}

async function lockRackPending(tx: Tx, storeId: string, stockItemId: string): Promise<LockedRackPending> {
  await tx.$executeRaw`
    INSERT INTO "RackPending" ("id", "storeId", "stockItemId", "pendingIn", "pendingOut", "version", "createdAt", "updatedAt")
    VALUES (${randomUUID().replace(/-/g, '')}, ${storeId}, ${stockItemId}, 0, 0, 0, CURRENT_TIMESTAMP(3), CURRENT_TIMESTAMP(3))
    ON CONFLICT ("storeId", "stockItemId") DO NOTHING
  `;
  const rows = await tx.$queryRaw<LockedRackPending[]>`
    SELECT "id", "pendingIn", "pendingOut", "version" FROM "RackPending"
    WHERE "storeId" = ${storeId} AND "stockItemId" = ${stockItemId}
    FOR UPDATE
  `;
  if (!rows[0]) throw new DomainError('The pending rack task could not be locked. Please retry.', 'RACK_PENDING_LOCK');
  return rows[0];
}

async function touchRack(tx: Tx, rackId: string, user: SessionUser): Promise<void> {
  await tx.inventoryRack.update({
    where: { id: rackId },
    data: {
      updatedById: user.id,
      updatedByName: user.name,
      version: { increment: 1 },
    },
  });
}

async function requireStockItem(tx: Tx, stockItemId: string): Promise<{ id: string; isActive: boolean }> {
  const item = await tx.stockItem.findUnique({ where: { id: stockItemId }, select: { id: true, isActive: true } });
  if (!item) throw new NotFoundError('Stock item');
  return item;
}

function isUniqueConstraint(error: unknown): boolean {
  return Boolean(
    error &&
      typeof error === 'object' &&
      'code' in error &&
      (error as { code?: unknown }).code === 'P2002',
  );
}

/**
 * Rack store is a profile preference, separate from the global store switcher.
 * Validates rack access and store scope, then persists the preference on the
 * user's metadata.
 */
export async function setRackStorePreference(user: SessionUser, storeId: string): Promise<void> {
  const hasRackAccess =
    user.isSuperAdmin ||
    ([
      'inventory.racks.view',
      'inventory.racks.manage',
      'inventory.racks.in',
      'inventory.racks.out',
      'inventory.racks.transfer',
      'inventory.ready_parcel.view',
    ] as const).some((permission) => can(user, permission));
  if (!hasRackAccess) throw new ForbiddenError('You do not have permission to use rack operations.');
  if (!hasStoreAccess(user, storeId)) throw new ForbiddenError('You do not have access to that store.');
  const store = await prisma.store.findFirst({ where: { id: storeId, isActive: true, deletedAt: null }, select: { id: true } });
  if (!store) throw new NotFoundError('Store');
  const current = await prisma.user.findUnique({ where: { id: user.id }, select: { metadata: true } });
  const metadata = current?.metadata && typeof current.metadata === 'object' && !Array.isArray(current.metadata)
    ? (current.metadata as Record<string, Prisma.JsonValue>)
    : {};
  await prisma.user.update({
    where: { id: user.id },
    data: { metadata: { ...metadata, rackStoreId: storeId } as Prisma.InputJsonValue },
  });
}
