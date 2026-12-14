import 'server-only';

import type { AdjustmentReasonKind, InventoryBucket, Prisma } from '@prisma/client';
import { prisma, type Tx } from '@/lib/db';
import { withTransaction } from '@/lib/db-utils';
import { ConflictError, DomainError, ForbiddenError, NotFoundError, ValidationError, VersionConflictError } from '@/lib/errors';
import { nextDocumentNumber } from '@/lib/documents';
import { recordActivity } from '@/lib/activity';
import { reserveIdempotencyKey } from '@/lib/idempotency';
import { parseBusinessDate } from '@/lib/dates';
import { applyMovements, reverseMovements } from '@/features/inventory/service';
import { BUCKET_LABELS, BUCKET_SCOPE } from '@/features/inventory/types';
import { canAccessStore, type SessionUser } from '@/lib/auth/session';

/**
 * Inventory adjustments (policy §12).
 *
 * An adjustment is a document with a header and any number of lines. A Draft
 * holds no stock; posting writes every line's movement and the header status in
 * one transaction. Posted adjustments are never edited or deleted — they are
 * reversed (compensating movements) and, if needed, replaced.
 */

export type AdjustmentLineInput = {
  stockItemId: string;
  sourceBucket: InventoryBucket;
  destinationBucket: InventoryBucket;
  quantity: number;
  reason?: string | null;
};

export type AdjustmentInput = {
  storeId: string;
  adjustmentDate?: string | null;
  reasonKind: AdjustmentReasonKind;
  reason: string;
  note?: string | null;
  lines: AdjustmentLineInput[];
  idempotencyKey?: string | null;
  /** Post immediately after creating the document (the common workflow). */
  post?: boolean;
};

function assertLineScope(line: AdjustmentLineInput): void {
  if (line.sourceBucket === line.destinationBucket) {
    throw new ValidationError('An adjustment line needs a source and a destination bucket that differ.');
  }
  if (!Number.isInteger(line.quantity) || line.quantity <= 0) {
    throw new ValidationError('Adjustment quantities must be whole numbers greater than zero.');
  }
  const sourceScope = BUCKET_SCOPE[line.sourceBucket];
  const destinationScope = BUCKET_SCOPE[line.destinationBucket];
  if (!sourceScope || !destinationScope) throw new ValidationError('Choose valid inventory buckets.');
}

function requireAdjust(user: SessionUser): void {
  if (!user.isAdministrator && !user.permissions.has('inventory.adjust')) {
    throw new ForbiddenError('You need the "inventory.adjust" permission to change inventory.');
  }
}

export async function createAdjustment(
  user: SessionUser,
  input: AdjustmentInput,
): Promise<{ id: string; code: string; status: 'DRAFT' | 'POSTED' }> {
  requireAdjust(user);
  if (!canAccessStore(user, input.storeId)) throw new ForbiddenError('You do not have access to that store.');
  if (input.reason.trim().length < 5) throw new ValidationError('Describe the reason (at least 5 characters).', { reason: ['Too short'] });
  if (input.lines.length === 0) throw new ValidationError('Add at least one adjustment line.');
  for (const line of input.lines) assertLineScope(line);

  return withTransaction(async (tx) => {
    const store = await tx.store.findUnique({ where: { id: input.storeId }, select: { id: true, name: true, isActive: true } });
    if (!store || !store.isActive) throw new ValidationError('Choose an active store.', { storeId: ['Store not found'] });

    const items = await tx.stockItem.findMany({
      where: { id: { in: input.lines.map((line) => line.stockItemId) }, isActive: true },
      select: { id: true, sku: true, title: true },
    });
    if (items.length !== new Set(input.lines.map((line) => line.stockItemId)).size) {
      throw new ValidationError('One or more items are no longer available.');
    }

    await reserveIdempotencyKey(tx, input.idempotencyKey, 'inventory.adjustment.create');
    const code = await nextDocumentNumber(tx, 'ADJUSTMENT');
    const adjustment = await tx.inventoryAdjustment.create({
      data: {
        code,
        storeId: store.id,
        adjustmentDate: input.adjustmentDate ? parseBusinessDate(input.adjustmentDate) : new Date(),
        reasonKind: input.reasonKind,
        reason: input.reason,
        note: input.note ?? null,
        status: 'DRAFT',
        createdById: user.id,
        createdByName: user.name,
        idempotencyKey: input.idempotencyKey ?? null,
        lines: {
          create: input.lines.map((line, index) => ({
            stockItemId: line.stockItemId,
            sourceBucket: line.sourceBucket,
            destinationBucket: line.destinationBucket,
            storeId: BUCKET_SCOPE[line.destinationBucket] === 'store' || BUCKET_SCOPE[line.sourceBucket] === 'store' ? store.id : null,
            quantity: line.quantity,
            reason: line.reason ?? null,
            position: index,
          })),
        },
      },
      select: { id: true, code: true },
    });

    if (input.post) {
      await postAdjustmentTx(tx, user, adjustment.id);
    }
    if (input.idempotencyKey) {
      await tx.idempotencyKey.updateMany({ where: { key: input.idempotencyKey }, data: { resultRef: adjustment.id } });
    }
    await recordActivity(tx, user, {
      module: 'inventory',
      action: input.post ? 'ADJUSTMENT_POSTED' : 'ADJUSTMENT_CREATED',
      entityType: 'InventoryAdjustment',
      entityId: adjustment.id,
      entityRef: adjustment.code,
      storeId: store.id,
      reason: input.reason,
      afterData: { lines: input.lines.length, reasonKind: input.reasonKind },
    });
    return { id: adjustment.id, code: adjustment.code, status: input.post ? 'POSTED' as const : 'DRAFT' as const };
  });
}

/** Posts every line of a draft adjustment and its header in the caller's tx. */
export async function postAdjustmentTx(tx: Tx, user: SessionUser, adjustmentId: string): Promise<void> {
  const adjustment = await tx.inventoryAdjustment.findUnique({
    where: { id: adjustmentId },
    select: {
      id: true,
      code: true,
      storeId: true,
      status: true,
      version: true,
      lines: { orderBy: { position: 'asc' }, select: { id: true, stockItemId: true, sourceBucket: true, destinationBucket: true, quantity: true, reason: true } },
    },
  });
  if (!adjustment) throw new NotFoundError('Adjustment');
  if (adjustment.status !== 'DRAFT') throw new DomainError('Only a draft adjustment can be posted.', 'INVALID_STATUS');
  if (adjustment.lines.length === 0) throw new ValidationError('Add at least one adjustment line before posting.');

  const movements = adjustment.lines.map((line) => ({
    stockItemId: line.stockItemId,
    sourceBucket: line.sourceBucket,
    destinationBucket: line.destinationBucket,
    sourceStoreId: BUCKET_SCOPE[line.sourceBucket] === 'store' ? adjustment.storeId : null,
    destinationStoreId: BUCKET_SCOPE[line.destinationBucket] === 'store' ? adjustment.storeId : null,
    quantity: line.quantity,
    type: 'INVENTORY_ADJUSTMENT' as const,
    referenceType: 'InventoryAdjustment',
    referenceId: adjustment.id,
    referenceNumber: adjustment.code,
    referenceLineId: line.id,
    reason: line.reason ?? adjustment.code,
  }));
  const applied = await applyMovements(tx, movements, { actorId: user.id, actorName: user.name, referenceLabel: adjustment.code });

  for (const [index, line] of adjustment.lines.entries()) {
    const movement = applied[index];
    await tx.inventoryAdjustmentLine.update({
      where: { id: line.id },
      data: { movementIds: movement ? [movement.movementId] : [] },
    });
  }
  const claimed = await tx.inventoryAdjustment.updateMany({
    where: { id: adjustment.id, status: 'DRAFT', version: adjustment.version },
    data: { status: 'POSTED', postedAt: new Date(), postedById: user.id, postedByName: user.name, version: { increment: 1 } },
  });
  if (claimed.count !== 1) throw new VersionConflictError('adjustment');
}

export async function postAdjustment(user: SessionUser, adjustmentId: string): Promise<void> {
  requireAdjust(user);
  await withTransaction(async (tx) => {
    const adjustment = await tx.inventoryAdjustment.findUnique({ where: { id: adjustmentId }, select: { storeId: true, code: true } });
    if (!adjustment) throw new NotFoundError('Adjustment');
    if (!canAccessStore(user, adjustment.storeId)) throw new ForbiddenError('You do not have access to that store.');
    await postAdjustmentTx(tx, user, adjustmentId);
    await recordActivity(tx, user, {
      module: 'inventory',
      action: 'ADJUSTMENT_POSTED',
      entityType: 'InventoryAdjustment',
      entityId: adjustmentId,
      entityRef: adjustment.code,
      storeId: adjustment.storeId,
    });
  });
}

/**
 * Reverses a posted adjustment with compensating movements, then posts an
 * optional replacement adjustment built from the same lines.
 */
export async function reverseAdjustment(
  user: SessionUser,
  input: { adjustmentId: string; reason: string },
): Promise<{ reversalId: string; code: string }> {
  if (!user.isAdministrator && !user.permissions.has('inventory.override')) {
    throw new ForbiddenError('You need the "inventory.override" permission to reverse an adjustment.');
  }
  if (input.reason.trim().length < 5) throw new ValidationError('A reason of at least 5 characters is required.', { reason: ['Required'] });

  return withTransaction(async (tx) => {
    const adjustment = await tx.inventoryAdjustment.findUnique({
      where: { id: input.adjustmentId },
      select: {
        id: true,
        code: true,
        storeId: true,
        status: true,
        reasonKind: true,
        lines: { orderBy: { position: 'asc' }, select: { id: true, stockItemId: true, sourceBucket: true, destinationBucket: true, quantity: true, reason: true, movementIds: true } },
      },
    });
    if (!adjustment) throw new NotFoundError('Adjustment');
    if (!canAccessStore(user, adjustment.storeId)) throw new ForbiddenError('You do not have access to that store.');
    if (adjustment.status !== 'POSTED') throw new DomainError('Only a posted adjustment can be reversed.', 'INVALID_STATUS');

    const movementIds = adjustment.lines.flatMap((line) => (Array.isArray(line.movementIds) ? (line.movementIds as string[]) : []));
    const movementRows = await tx.inventoryMovement.findMany({
      where: {
        OR: [
          ...(movementIds.length > 0 ? [{ id: { in: movementIds } }] : []),
          { referenceType: 'InventoryAdjustment', referenceId: adjustment.id, reversesMovementId: null },
        ],
      },
      select: { id: true, stockItemId: true, sourceBucket: true, destinationBucket: true, sourceStoreId: true, destinationStoreId: true, quantity: true, reversesMovementId: true },
    });
    if (movementRows.length === 0) throw new ConflictError('No posted movements were found for this adjustment.');
    if (movementRows.some((movement) => movement.reversesMovementId)) {
      throw new ConflictError('This adjustment is already a reversal and cannot be reversed again.');
    }

    const code = await nextDocumentNumber(tx, 'ADJUSTMENT');
    const reversal = await tx.inventoryAdjustment.create({
      data: {
        code,
        storeId: adjustment.storeId,
        adjustmentDate: new Date(),
        reasonKind: adjustment.reasonKind,
        reason: `Reversal of ${adjustment.code}: ${input.reason}`,
        status: 'POSTED',
        reversesAdjustmentId: adjustment.id,
        postedAt: new Date(),
        postedById: user.id,
        postedByName: user.name,
        createdById: user.id,
        createdByName: user.name,
        lines: {
          create: adjustment.lines.map((line, index) => ({
            stockItemId: line.stockItemId,
            sourceBucket: line.destinationBucket,
            destinationBucket: line.sourceBucket,
            storeId: BUCKET_SCOPE[line.destinationBucket] === 'store' || BUCKET_SCOPE[line.sourceBucket] === 'store' ? adjustment.storeId : null,
            quantity: line.quantity,
            reason: `Reversal of ${adjustment.code}`,
            position: index,
          })),
        },
      },
      select: { id: true, code: true },
    });

    const applied = await reverseMovements(
      tx,
      movementRows,
      {
        reason: `Adjustment ${adjustment.code} reversed: ${input.reason}`,
        referenceType: 'InventoryAdjustment',
        referenceId: reversal.id,
        referenceNumber: reversal.code,
      },
      { actorId: user.id, actorName: user.name, referenceLabel: reversal.code },
    );

    const reversalLines = await tx.inventoryAdjustmentLine.findMany({ where: { adjustmentId: reversal.id }, orderBy: { position: 'asc' }, select: { id: true } });
    for (const [index, line] of reversalLines.entries()) {
      const movement = applied[index];
      if (!movement) continue;
      await tx.inventoryAdjustmentLine.update({ where: { id: line.id }, data: { movementIds: [movement.movementId] } });
    }

    await tx.inventoryAdjustment.update({
      where: { id: adjustment.id },
      data: { status: 'REVERSED', reversedAt: new Date(), reversedById: user.id, reversedByName: user.name, reversalReason: input.reason, version: { increment: 1 } },
    });
    await recordActivity(tx, user, {
      module: 'inventory',
      action: 'ADJUSTMENT_REVERSED',
      entityType: 'InventoryAdjustment',
      entityId: adjustment.id,
      entityRef: adjustment.code,
      storeId: adjustment.storeId,
      reason: input.reason,
      afterData: { reversal: reversal.code },
    });
    return { reversalId: reversal.id, code: reversal.code };
  });
}

export async function listAdjustments(params: { storeId: string | null; q?: string; status?: string; page: number; pageSize: number }) {
  const conditions: Prisma.InventoryAdjustmentWhereInput[] = [];
  if (params.storeId) conditions.push({ storeId: params.storeId });
  if (params.status) conditions.push({ status: params.status as never });
  if (params.q) {
    conditions.push({
      OR: [
        { code: { contains: params.q } },
        { reason: { contains: params.q } },
        { lines: { some: { stockItem: { is: { OR: [{ sku: { contains: params.q } }, { title: { contains: params.q } }] } } } } },
      ],
    });
  }
  const where: Prisma.InventoryAdjustmentWhereInput = conditions.length > 0 ? { AND: conditions } : {};
  const [rows, total] = await Promise.all([
    prisma.inventoryAdjustment.findMany({
      where,
      skip: (params.page - 1) * params.pageSize,
      take: params.pageSize,
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        code: true,
        status: true,
        adjustmentDate: true,
        reasonKind: true,
        reason: true,
        postedByName: true,
        reversedAt: true,
        createdAt: true,
        store: { select: { name: true } },
        lines: { select: { id: true, quantity: true, sourceBucket: true, destinationBucket: true, stockItem: { select: { sku: true, title: true } } } },
      },
    }),
    prisma.inventoryAdjustment.count({ where }),
  ]);
  return { rows, total };
}

export async function getAdjustment(id: string) {
  const adjustment = await prisma.inventoryAdjustment.findUnique({
    where: { id },
    include: {
      store: { select: { name: true } },
      lines: { orderBy: { position: 'asc' }, include: { stockItem: { select: { sku: true, title: true, variantLabel: true } } } },
    },
  });
  if (!adjustment) throw new NotFoundError('Adjustment');
  return adjustment;
}

export { BUCKET_LABELS };
export type { InventoryBucket };
