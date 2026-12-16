import 'server-only';

import { randomUUID } from 'node:crypto';
import { prisma, type Tx } from '@/lib/db';
import { withTransaction } from '@/lib/db-utils';
import {
  ConflictError,
  DomainError,
  ForbiddenError,
  NotFoundError,
  ValidationError,
  VersionConflictError,
} from '@/lib/errors';
import { reserveIdempotencyKey } from '@/lib/idempotency';
import { recordActivity } from '@/lib/activity';
import { canAccessStore, type SessionUser } from '@/lib/auth/session';

const RACK_MUTATION_SCOPE = 'inventory.racks.mutate';
const MAX_STORED_QUANTITY = 2_147_483_647;

type LockedRack = { id: string; storeId: string; number: number; version: number };
type LockedRackStock = { id: string; quantity: number; version: number };
type LockedRackPending = { id: string; pendingIn: number; pendingOut: number; version: number };

function requireRackManager(user: SessionUser): void {
  if (!user.isAdministrator && !user.permissions.has('inventory.racks.manage')) {
    throw new ForbiddenError('You need the "inventory.racks.manage" permission to change rack locations or quantities.');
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
  if (!canAccessStore(user, storeId)) throw new ForbiddenError('You do not have access to that store.');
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
    SELECT id, isActive FROM Store WHERE id = ${storeId} FOR UPDATE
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
    SELECT id, storeId, number, version FROM InventoryRack WHERE id = ${rackId} FOR UPDATE
  `;
  const rack = rows[0];
  if (!rack) throw new NotFoundError('Rack');
  return rack;
}

async function lockRackStock(tx: Tx, rackId: string, stockItemId: string): Promise<LockedRackStock> {
  await tx.$executeRaw`
    INSERT IGNORE INTO RackStock (id, rackId, stockItemId, quantity, version, createdAt, updatedAt)
    VALUES (${randomUUID().replace(/-/g, '')}, ${rackId}, ${stockItemId}, 0, 0, NOW(3), NOW(3))
  `;
  const rows = await tx.$queryRaw<LockedRackStock[]>`
    SELECT id, quantity, version FROM RackStock
    WHERE rackId = ${rackId} AND stockItemId = ${stockItemId}
    FOR UPDATE
  `;
  if (!rows[0]) throw new DomainError('The rack stock row could not be locked. Please retry.', 'RACK_STOCK_LOCK');
  return rows[0];
}

async function lockRackPending(tx: Tx, storeId: string, stockItemId: string): Promise<LockedRackPending> {
  await tx.$executeRaw`
    INSERT IGNORE INTO RackPending (id, storeId, stockItemId, pendingIn, pendingOut, version, createdAt, updatedAt)
    VALUES (${randomUUID().replace(/-/g, '')}, ${storeId}, ${stockItemId}, 0, 0, 0, NOW(3), NOW(3))
  `;
  const rows = await tx.$queryRaw<LockedRackPending[]>`
    SELECT id, pendingIn, pendingOut, version FROM RackPending
    WHERE storeId = ${storeId} AND stockItemId = ${stockItemId}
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

async function assertRackStockIncrease(
  tx: Tx,
  input: {
    storeId: string;
    stockItemId: string;
    currentRackQuantity: number;
    nextRackQuantity: number;
    pending: LockedRackPending;
    itemIsActive: boolean;
  },
): Promise<void> {
  if (input.nextRackQuantity <= input.currentRackQuantity) return;
  if (!input.itemIsActive) throw new ValidationError('Archived stock items cannot be assigned to a rack.');

  const [rackRows, balances] = await Promise.all([
    tx.$queryRaw<Array<{ id: string; quantity: number }>>`
      SELECT rs.id, rs.quantity
      FROM RackStock rs
      INNER JOIN InventoryRack ir ON ir.id = rs.rackId
      WHERE ir.storeId = ${input.storeId} AND rs.stockItemId = ${input.stockItemId}
      ORDER BY rs.rackId
      FOR UPDATE
    `,
    tx.inventoryBalance.findMany({
      where: { storeId: input.storeId, stockItemId: input.stockItemId, bucket: { in: ['AVAILABLE', 'BOOKED'] } },
      select: { quantity: true },
    }),
  ]);
  const currentTotal = rackRows.reduce((total, row) => total + row.quantity, 0);
  const nextTotal = currentTotal - input.currentRackQuantity + input.nextRackQuantity;
  const onHand = balances.reduce((total, balance) => total + balance.quantity, 0);
  // Pending rack-out stock is still physically in a rack until staff pull it.
  // Pending rack-in is not counted as placed until the put-away is completed.
  const maximumRackQuantity = onHand + input.pending.pendingOut;
  if (nextTotal > maximumRackQuantity) {
    throw new ConflictError(`Rack quantities cannot exceed On hand plus pending rack-out stock (${maximumRackQuantity} units).`);
  }
}

export async function createRack(
  user: SessionUser,
  input: { storeId: string; number: number; idempotencyKey: string },
): Promise<{ id: string; number: number; version: number }> {
  requireRackManager(user);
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
  requireRackManager(user);
  assertRackNumber(input.number);

  return withTransaction(async (tx) => {
    await reserveMutation(tx, input.idempotencyKey);
    const rack = await lockRack(tx, input.rackId, user);
    if (rack.version !== input.expectedVersion) throw new VersionConflictError('rack');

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
  requireRackManager(user);

  return withTransaction(async (tx) => {
    await reserveMutation(tx, input.idempotencyKey);
    const rack = await lockRack(tx, input.rackId, user);
    if (rack.version !== input.expectedVersion) throw new VersionConflictError('rack');

    const rows = await tx.$queryRaw<Array<{ quantity: number }>>`
      SELECT quantity FROM RackStock WHERE rackId = ${rack.id} ORDER BY stockItemId FOR UPDATE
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

/** Sets the physical count directly; it never writes an inventory movement or bucket balance. */
export async function setRackStock(
  user: SessionUser,
  input: { rackId: string; stockItemId: string; quantity: number; expectedVersion: number; idempotencyKey: string },
): Promise<{ rackId: string; stockItemId: string; quantity: number; version: number; pendingInApplied: number; pendingOutApplied: number }> {
  requireRackManager(user);
  assertQuantity(input.quantity);

  return withTransaction(async (tx) => {
    await reserveMutation(tx, input.idempotencyKey);
    const rack = await lockRack(tx, input.rackId, user);
    const item = await requireStockItem(tx, input.stockItemId);
    const pending = await lockRackPending(tx, rack.storeId, input.stockItemId);
    const stock = await lockRackStock(tx, rack.id, input.stockItemId);
    if (stock.version !== input.expectedVersion) throw new VersionConflictError('rack stock');
    await assertRackStockIncrease(tx, {
      storeId: rack.storeId,
      stockItemId: input.stockItemId,
      currentRackQuantity: stock.quantity,
      nextRackQuantity: input.quantity,
      pending,
      itemIsActive: item.isActive,
    });
    const stockDelta = input.quantity - stock.quantity;
    const pendingInApplied = stockDelta > 0 ? Math.min(pending.pendingIn, stockDelta) : 0;
    const pendingOutApplied = stockDelta < 0 ? Math.min(pending.pendingOut, Math.abs(stockDelta)) : 0;

    const updated = await tx.rackStock.updateMany({
      where: { id: stock.id, version: input.expectedVersion },
      data: { quantity: input.quantity, version: { increment: 1 }, updatedAt: new Date() },
    });
    if (updated.count !== 1) throw new VersionConflictError('rack stock');
    if (pendingInApplied > 0 || pendingOutApplied > 0) {
      const pendingUpdated = await tx.rackPending.updateMany({
        where: {
          id: pending.id,
          version: pending.version,
          ...(pendingInApplied > 0 ? { pendingIn: { gte: pendingInApplied } } : { pendingOut: { gte: pendingOutApplied } }),
        },
        data: {
          ...(pendingInApplied > 0 ? { pendingIn: { decrement: pendingInApplied } } : { pendingOut: { decrement: pendingOutApplied } }),
          version: { increment: 1 },
          updatedAt: new Date(),
        },
      });
      if (pendingUpdated.count !== 1) throw new VersionConflictError('pending rack task');
    }
    await touchRack(tx, rack.id, user);
    await recordActivity(tx, user, {
      module: 'inventory.racks',
      action: 'RACK_STOCK_COUNT_SET',
      entityType: 'InventoryRack',
      entityId: rack.id,
      entityRef: `Rack ${rack.number}`,
      storeId: rack.storeId,
    });
    await finishMutation(tx, input.idempotencyKey, rack.id);
    return {
      rackId: rack.id,
      stockItemId: input.stockItemId,
      quantity: input.quantity,
      version: stock.version + 1,
      pendingInApplied,
      pendingOutApplied,
    };
  });
}

/** Fulfils a pending put-away or pull-out task and updates both stored values atomically. */
export async function applyRackTask(
  user: SessionUser,
  input: {
    rackId: string;
    stockItemId: string;
    task: 'IN' | 'OUT';
    quantity: number;
    expectedStockVersion: number;
    expectedPendingVersion: number;
    idempotencyKey: string;
  },
): Promise<{ rackId: string; stockItemId: string; task: 'IN' | 'OUT'; quantity: number }> {
  requireRackManager(user);
  assertQuantity(input.quantity, false);

  return withTransaction(async (tx) => {
    await reserveMutation(tx, input.idempotencyKey);
    const rack = await lockRack(tx, input.rackId, user);
    await requireStockItem(tx, input.stockItemId);
    const pending = await lockRackPending(tx, rack.storeId, input.stockItemId);
    const stock = await lockRackStock(tx, rack.id, input.stockItemId);
    if (stock.version !== input.expectedStockVersion) throw new VersionConflictError('rack stock');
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
        version: input.expectedStockVersion,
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
    return { rackId: rack.id, stockItemId: input.stockItemId, task: input.task, quantity: input.quantity };
  });
}

function isUniqueConstraint(error: unknown): boolean {
  return Boolean(
    error &&
      typeof error === 'object' &&
      'code' in error &&
      (error as { code?: unknown }).code === 'P2002',
  );
}

/** Read model for one store's physical racks, pending tasks, and On hand item selector. */
export async function getRackWorkspace(storeId: string) {
  const store = await prisma.store.findUnique({
    where: { id: storeId },
    select: { id: true, name: true, isActive: true },
  });
  if (!store) throw new NotFoundError('Store');

  const [racks, pending, items, balances] = await Promise.all([
    prisma.inventoryRack.findMany({
      where: { storeId },
      orderBy: [{ number: 'asc' }, { id: 'asc' }],
      select: {
        id: true,
        number: true,
        version: true,
        createdAt: true,
        updatedAt: true,
        updatedByName: true,
        stockRows: {
          orderBy: { stockItemId: 'asc' },
          select: {
            id: true,
            stockItemId: true,
            quantity: true,
            version: true,
            stockItem: { select: { sku: true, title: true, variantLabel: true, isActive: true } },
          },
        },
      },
    }),
    prisma.rackPending.findMany({
      where: { storeId, OR: [{ pendingIn: { gt: 0 } }, { pendingOut: { gt: 0 } }] },
      orderBy: { stockItem: { title: 'asc' } },
      select: {
        stockItemId: true,
        pendingIn: true,
        pendingOut: true,
        version: true,
        stockItem: { select: { sku: true, title: true, variantLabel: true, isActive: true } },
      },
    }),
    prisma.stockItem.findMany({
      where: { isActive: true },
      orderBy: [{ title: 'asc' }, { sku: 'asc' }],
      select: { id: true, sku: true, title: true, variantLabel: true },
    }),
    prisma.inventoryBalance.findMany({
      where: { storeId, bucket: { in: ['AVAILABLE', 'BOOKED'] } },
      select: { stockItemId: true, bucket: true, quantity: true },
    }),
  ]);

  const onHand = new Map<string, number>();
  for (const balance of balances) {
    onHand.set(balance.stockItemId, (onHand.get(balance.stockItemId) ?? 0) + balance.quantity);
  }
  const rackableItemIds = new Set<string>();
  for (const rack of racks) {
    for (const row of rack.stockRows) if (row.quantity > 0) rackableItemIds.add(row.stockItemId);
  }
  for (const row of pending) rackableItemIds.add(row.stockItemId);
  const totalOnHand = [...onHand.values()].reduce((total, quantity) => total + quantity, 0);

  return {
    store: { id: store.id, name: store.name, isActive: store.isActive },
    racks,
    pending,
    totalOnHand,
    items: items
      .filter((item) => (onHand.get(item.id) ?? 0) > 0 || rackableItemIds.has(item.id))
      .map((item) => ({ ...item, onHand: onHand.get(item.id) ?? 0 })),
  };
}
