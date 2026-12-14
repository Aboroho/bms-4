import 'server-only';

import { Prisma } from '@prisma/client';
import type { Adjustment, InventoryBucket } from '@prisma/client';
import { prisma, type Tx } from '@/lib/db';
import { withTransaction } from '@/lib/db-utils';
import { DomainError, NotFoundError, ValidationError } from '@/lib/errors';
import { nextDocumentNumber } from '@/lib/documents';
import { reserveIdempotencyKey } from '@/lib/idempotency';
import { recordActivity } from '@/lib/activity';
import { parseBusinessDate } from '@/lib/dates';
import { isAdjustmentPairAllowed, type Bucket } from '@/features/inventory/buckets';
import { postMovements, reverseMovements } from '@/features/inventory/movement-service';
import { actorFromUser } from '@/features/orders/transition-service';
import type { SessionUser } from '@/lib/auth/session';
import { assertPermission, assertStoreAccess } from '@/lib/authz';

/**
 * Inventory adjustments.
 *
 * An adjustment is a header plus lines. Each line names a variant, a source and
 * destination bucket, and a quantity. Drafts may be edited; posting writes the
 * movements and locks the document; corrections are reversal + replacement.
 *
 * Allowed bucket pairs come from `buckets.ts` (NULL/ON_HAND/DAMAGED only): the
 * vendor buckets belong to purchasing and the lifecycle buckets belong to orders.
 */

export type AdjustmentInput = {
  storeId: string;
  adjustmentDate?: string;
  reason: string;
  notes?: string | null;
  lines: Array<{ variantId: string; fromBucket: Bucket; toBucket: Bucket; quantity: number; note?: string | null }>;
  idempotencyKey?: string;
};

function validateLines(lines: AdjustmentInput['lines']): AdjustmentInput['lines'] {
  const usable = lines.filter((line) => line.quantity > 0);
  if (usable.length === 0) throw new ValidationError('Add at least one line with a quantity.', { lines: ['Add at least one line'] });
  for (const line of usable) {
    if (!isAdjustmentPairAllowed(line.fromBucket, line.toBucket)) {
      throw new ValidationError(
        `Adjustments can only move stock between Null, On hand and Damaged (got ${line.fromBucket} → ${line.toBucket}).`,
        { lines: ['Invalid bucket pair'] },
      );
    }
  }
  return usable;
}

export async function createAdjustment(user: SessionUser, input: AdjustmentInput): Promise<{ id: string; code: string }> {
  assertPermission(user, 'inventory.adjust.create');
  assertStoreAccess(user, input.storeId);
  return withTransaction(async (tx) => {
    await reserveIdempotencyKey(tx, input.idempotencyKey, 'adjustment.create');
    const store = await tx.store.findUnique({ where: { id: input.storeId }, select: { id: true, isActive: true } });
    if (!store || !store.isActive) throw new ValidationError('Choose an active store.', { storeId: ['Choose an active store'] });
    if (!input.reason.trim()) throw new ValidationError('Enter an adjustment reason.', { reason: ['Enter a reason'] });
    const lines = validateLines(input.lines);

    const variants = await tx.productVariant.findMany({
      where: { id: { in: lines.map((line) => line.variantId) } },
      select: { id: true, sku: true, label: true, product: { select: { title: true } } },
    });
    if (variants.length !== new Set(lines.map((line) => line.variantId)).size) {
      throw new ValidationError('One or more variants no longer exist.');
    }

    const code = await nextDocumentNumber(tx, 'ADJUSTMENT');
    const adjustment = await tx.adjustment.create({
      data: {
        code,
        storeId: input.storeId,
        adjustmentDate: input.adjustmentDate ? parseBusinessDate(input.adjustmentDate) : new Date(),
        reason: input.reason.trim(),
        notes: input.notes?.trim() || null,
        status: 'DRAFT',
        createdById: user.id,
        createdByName: user.name,
        idempotencyKey: input.idempotencyKey ?? null,
        lines: {
          create: lines.map((line) => {
            const variant = variants.find((candidate) => candidate.id === line.variantId)!;
            return {
              variantId: line.variantId,
              fromBucket: line.fromBucket as InventoryBucket,
              toBucket: line.toBucket as InventoryBucket,
              quantity: line.quantity,
              note: line.note?.trim() || null,
              snapshotTitle: variant.product.title,
              snapshotSku: variant.sku,
              snapshotVariantLabel: variant.label,
            };
          }),
        },
      },
      select: { id: true, code: true },
    });
    if (input.idempotencyKey) {
      await tx.idempotencyKey.updateMany({ where: { key: input.idempotencyKey }, data: { resultRef: adjustment.id } });
    }
    await recordActivity(tx, user, {
      module: 'inventory',
      action: 'ADJUSTMENT_CREATED',
      entityType: 'Adjustment',
      entityId: adjustment.id,
      entityRef: adjustment.code,
      storeId: input.storeId,
      afterData: { lines: lines.length, reason: input.reason },
    });
    return adjustment;
  });
}

export async function updateAdjustment(
  user: SessionUser,
  input: { adjustmentId: string } & Omit<AdjustmentInput, 'idempotencyKey'>,
): Promise<void> {
  await withTransaction(async (tx) => {
    const adjustmentRows = await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM Adjustment WHERE id = ${input.adjustmentId} FOR UPDATE`;
    if (!adjustmentRows[0]) throw new NotFoundError('Adjustment');
    const adjustment = await tx.adjustment.findUnique({ where: { id: input.adjustmentId } });
    if (!adjustment) throw new NotFoundError('Adjustment');
    if (adjustment.status !== 'DRAFT') throw new DomainError('Only draft adjustments can be edited.', 'INVALID_STATUS');
    const lines = validateLines(input.lines);
    const variants = await tx.productVariant.findMany({
      where: { id: { in: lines.map((line) => line.variantId) } },
      select: { id: true, sku: true, label: true, product: { select: { title: true } } },
    });
    await tx.adjustmentLine.deleteMany({ where: { adjustmentId: adjustment.id } });
    await tx.adjustment.update({
      where: { id: adjustment.id },
      data: {
        storeId: input.storeId,
        adjustmentDate: input.adjustmentDate ? parseBusinessDate(input.adjustmentDate) : adjustment.adjustmentDate,
        reason: input.reason.trim(),
        notes: input.notes?.trim() || null,
        lines: {
          create: lines.map((line) => {
            const variant = variants.find((candidate) => candidate.id === line.variantId)!;
            return {
              variantId: line.variantId,
              fromBucket: line.fromBucket as InventoryBucket,
              toBucket: line.toBucket as InventoryBucket,
              quantity: line.quantity,
              note: line.note?.trim() || null,
              snapshotTitle: variant.product.title,
              snapshotSku: variant.sku,
              snapshotVariantLabel: variant.label,
            };
          }),
        },
      },
    });
    await recordActivity(tx, user, {
      module: 'inventory',
      action: 'ADJUSTMENT_UPDATED',
      entityType: 'Adjustment',
      entityId: adjustment.id,
      entityRef: adjustment.code,
      storeId: adjustment.storeId,
    });
  });
}

/** Posts a draft adjustment: writes every movement and locks the document. */
export async function postAdjustment(
  user: SessionUser,
  input: { adjustmentId: string; reason?: string | null },
): Promise<{ movementCount: number }> {
  assertPermission(user, 'inventory.adjust.post');
  const actor = actorFromUser(user);
  return withTransaction(async (tx) => {
    const rows = await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM Adjustment WHERE id = ${input.adjustmentId} FOR UPDATE`;
    if (!rows[0]) throw new NotFoundError('Adjustment');
    const adjustment = await tx.adjustment.findUnique({ where: { id: input.adjustmentId }, include: { lines: true } });
    if (!adjustment) throw new NotFoundError('Adjustment');
    if (adjustment.status === 'POSTED') throw new DomainError('This adjustment is already posted.', 'INVALID_STATUS');
    if (adjustment.status === 'REVERSED') throw new DomainError('A reversed adjustment cannot be posted again.', 'INVALID_STATUS');
    if (adjustment.lines.length === 0) throw new ValidationError('This adjustment has no lines.');

    const movements = await postMovements(
      tx,
      adjustment.lines.map((line) => ({
        variantId: line.variantId,
        from: { bucket: line.fromBucket as Bucket, storeId: line.fromBucket === 'NULL' ? null : adjustment.storeId },
        to: { bucket: line.toBucket as Bucket, storeId: line.toBucket === 'NULL' ? null : adjustment.storeId },
        quantity: line.quantity,
        referenceType: 'ADJUSTMENT' as const,
        referenceId: adjustment.id,
        referenceNumber: adjustment.code,
        referenceLineId: line.id,
        reason: input.reason?.trim() || adjustment.reason,
      })),
      actor,
    );

    await tx.adjustment.update({
      where: { id: adjustment.id },
      data: {
        status: 'POSTED',
        postedAt: new Date(),
        postedById: user.id,
        postedByName: user.name,
      },
    });
    await recordActivity(tx, user, {
      module: 'inventory',
      action: 'ADJUSTMENT_POSTED',
      entityType: 'Adjustment',
      entityId: adjustment.id,
      entityRef: adjustment.code,
      storeId: adjustment.storeId,
      afterData: { lines: adjustment.lines.length, movements: movements.length },
    });
    return { movementCount: movements.length };
  });
}

/** Approves a posted adjustment (segregation of duties where configured). */
export async function approveAdjustment(user: SessionUser, input: { adjustmentId: string }): Promise<void> {
  assertPermission(user, 'inventory.adjust.approve');
  await withTransaction(async (tx) => {
    const adjustment = await tx.adjustment.findUnique({ where: { id: input.adjustmentId } });
    if (!adjustment) throw new NotFoundError('Adjustment');
    if (adjustment.status !== 'POSTED') throw new DomainError('Only a posted adjustment can be approved.', 'INVALID_STATUS');
    if (adjustment.approvedById) throw new DomainError('This adjustment is already approved.', 'ALREADY_APPROVED');
    await tx.adjustment.update({ where: { id: adjustment.id }, data: { approvedById: user.id, approvedByName: user.name } });
    await recordActivity(tx, user, {
      module: 'inventory',
      action: 'ADJUSTMENT_APPROVED',
      entityType: 'Adjustment',
      entityId: adjustment.id,
      entityRef: adjustment.code,
      storeId: adjustment.storeId,
    });
  });
}

/** Reverses a posted adjustment with compensating movements; posts a replacement draft. */
export async function reverseAdjustment(
  user: SessionUser,
  input: { adjustmentId: string; reason: string; createReplacement?: boolean },
): Promise<{ replacementId: string | null }> {
  assertPermission(user, 'inventory.adjust.reverse');
  const actor = actorFromUser(user);
  if (!input.reason || input.reason.trim().length < 5) {
    throw new ValidationError('A reversal reason of at least 5 characters is required.', { reason: ['Provide a reason'] });
  }
  return withTransaction(async (tx) => {
    const rows = await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM Adjustment WHERE id = ${input.adjustmentId} FOR UPDATE`;
    if (!rows[0]) throw new NotFoundError('Adjustment');
    const adjustment = await tx.adjustment.findUnique({ where: { id: input.adjustmentId }, include: { lines: true } });
    if (!adjustment) throw new NotFoundError('Adjustment');
    if (adjustment.status !== 'POSTED') throw new DomainError('Only a posted adjustment can be reversed.', 'INVALID_STATUS');

    const movements = await tx.inventoryMovement.findMany({ where: { referenceType: 'ADJUSTMENT', referenceId: adjustment.id }, select: { id: true } });
    await reverseMovements(tx, movements.map((movement) => movement.id), actor, `Adjustment ${adjustment.code} reversed: ${input.reason.trim()}`);
    await tx.adjustment.update({
      where: { id: adjustment.id },
      data: { status: 'REVERSED', reversedAt: new Date(), reversedById: user.id, reversedByName: user.name, reversalReason: input.reason.trim() },
    });

    let replacementId: string | null = null;
    if (input.createReplacement) {
      const code = await nextDocumentNumber(tx, 'ADJUSTMENT');
      const replacement = await tx.adjustment.create({
        data: {
          code,
          storeId: adjustment.storeId,
          adjustmentDate: new Date(),
          reason: `${adjustment.reason} (replacement)`,
          notes: adjustment.notes,
          status: 'DRAFT',
          createdById: user.id,
          createdByName: user.name,
          metadata: { replacesAdjustmentId: adjustment.id } as never,
          lines: {
            create: adjustment.lines.map((line) => ({
              variantId: line.variantId,
              fromBucket: line.fromBucket,
              toBucket: line.toBucket,
              quantity: line.quantity,
              note: line.note,
              snapshotTitle: line.snapshotTitle,
              snapshotSku: line.snapshotSku,
              snapshotVariantLabel: line.snapshotVariantLabel,
            })),
          },
        },
        select: { id: true },
      });
      replacementId = replacement.id;
    }

    await recordActivity(tx, user, {
      module: 'inventory',
      action: 'ADJUSTMENT_REVERSED',
      entityType: 'Adjustment',
      entityId: adjustment.id,
      entityRef: adjustment.code,
      reason: input.reason.trim(),
      storeId: adjustment.storeId,
      metadata: replacementId ? { replacementId } : undefined,
    });
    return { replacementId };
  });
}

export type AdjustmentListRow = Adjustment & {
  store: { id: string; name: string };
  _count: { lines: number };
};

export async function listAdjustments(filters: {
  storeId?: string | null;
  storeIds?: string[];
  status?: string;
  q?: string;
  page?: number;
  pageSize?: number;
}): Promise<{ rows: AdjustmentListRow[]; total: number; page: number; pageSize: number }> {
  const page = Math.max(1, filters.page ?? 1);
  const pageSize = Math.min(100, Math.max(10, filters.pageSize ?? 25));
  const where: Prisma.AdjustmentWhereInput = {};
  if (filters.storeId) where.storeId = filters.storeId;
  else if (filters.storeIds && filters.storeIds.length) where.storeId = { in: filters.storeIds };
  if (filters.status) where.status = filters.status as never;
  if (filters.q) {
    const q = filters.q.trim();
    where.OR = [{ code: { contains: q } }, { reason: { contains: q } }];
  }
  const [rows, total] = await Promise.all([
    prisma.adjustment.findMany({
      where,
      include: { store: { select: { id: true, name: true } }, _count: { select: { lines: true } } },
      orderBy: { createdAt: 'desc' },
      skip: (page - 1) * pageSize,
      take: pageSize,
    }),
    prisma.adjustment.count({ where }),
  ]);
  return { rows, total, page, pageSize };
}

export async function getAdjustmentDetail(adjustmentId: string) {
  const adjustment = await prisma.adjustment.findUnique({
    where: { id: adjustmentId },
    include: {
      store: true,
      lines: { include: { variant: { select: { id: true, sku: true, label: true, product: { select: { title: true } } } } } },
    },
  });
  if (!adjustment) throw new NotFoundError('Adjustment');
  return adjustment;
}

export type { Tx };
