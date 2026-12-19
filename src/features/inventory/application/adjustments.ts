import 'server-only';

import type { AdjustmentReasonKind, InventoryBucket, Prisma } from '@prisma/client';
import { prisma, type Tx } from '@/lib/db';
import { withTransaction } from '@/lib/db-utils';
import { ConflictError, DomainError, ForbiddenError, NotFoundError, ValidationError, VersionConflictError } from '@/lib/errors';
import { nextDocumentNumber } from '@/lib/documents';
import { recordActivity } from '@/lib/activity';
import { reserveIdempotencyKey } from '@/lib/idempotency';
import { parseBusinessDate } from '@/lib/dates';
import { applyMovements, reverseMovements } from '@/features/inventory/application/movement.service';
import { BUCKET_LABELS, BUCKET_SCOPE } from '@/features/inventory/domain/types';
import { canAccessStore, type SessionUser } from '@/lib/auth/session';

/**
 * Inventory adjustments (policy §5).
 *
 * An adjustment is a document with a header and any number of lines. A Draft
 * holds no stock; posting writes every line's movement and the header status in
 * one transaction. Posted adjustments are never edited or deleted — they are
 * reversed (compensating movements) and, if needed, replaced.
 *
 * Each line is one of five movements (§5.3): stock increase (Null → Available),
 * stock decrease (Available → Null), mark damaged (Available → Damaged), recover
 * damaged (Damaged → Available), or an explicit other correction between any two
 * buckets. The buckets that other workflows own — Booked, Outgoing transit and
 * Complete belong to orders; In air and Lost in air belong to purchases — are
 * reachable only through an authorised other correction (§5.3).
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

/**
 * Buckets whose contents are owned by another document's workflow. Reaching them
 * from an adjustment would let one screen contradict the order or purchase that
 * accounts for the same units, so only an explicit other correction may touch
 * them, and only with the override permission (§5.3).
 */
const WORKFLOW_BUCKETS: InventoryBucket[] = ['BOOKED', 'OUTGOING_TRANSIT', 'COMPLETE', 'IN_AIR', 'LOST_IN_AIR'];

/**
 * The five adjustment types of §5.3. The bucket pair identifies the type, so the
 * same choice cannot be recorded as two different things on two screens.
 */
export type AdjustmentType = 'STOCK_INCREASE' | 'STOCK_DECREASE' | 'MARK_DAMAGED' | 'RECOVER_DAMAGED' | 'OTHER_CORRECTION';

export function adjustmentTypeOf(line: { sourceBucket: InventoryBucket; destinationBucket: InventoryBucket }): AdjustmentType {
  if (line.sourceBucket === 'NULL' && line.destinationBucket === 'AVAILABLE') return 'STOCK_INCREASE';
  if (line.sourceBucket === 'AVAILABLE' && line.destinationBucket === 'NULL') return 'STOCK_DECREASE';
  if (line.sourceBucket === 'AVAILABLE' && line.destinationBucket === 'DAMAGED') return 'MARK_DAMAGED';
  if (line.sourceBucket === 'DAMAGED' && line.destinationBucket === 'AVAILABLE') return 'RECOVER_DAMAGED';
  return 'OTHER_CORRECTION';
}

/**
 * `declared` is the document's own acknowledgement that it is an other
 * correction. Policy §5.3 only lets workflow buckets move through that explicit
 * type *and* an authorised user — never through a stock increase dressed up in
 * the wrong buckets.
 */
function assertLineScope(
  line: AdjustmentLineInput,
  access: { canOverride: boolean; declaredOtherCorrection: boolean },
): void {
  if (line.sourceBucket === line.destinationBucket) {
    throw new ValidationError('An adjustment line needs a source and a destination bucket that differ.');
  }
  if (!Number.isInteger(line.quantity) || line.quantity <= 0) {
    throw new ValidationError('Adjustment quantities must be whole numbers greater than zero.');
  }
  if (line.sourceBucket === 'NULL' && line.destinationBucket === 'NULL') {
    throw new ValidationError('An adjustment needs at least one real bucket.');
  }
  const sourceScope = BUCKET_SCOPE[line.sourceBucket];
  const destinationScope = BUCKET_SCOPE[line.destinationBucket];
  if (!sourceScope || !destinationScope) throw new ValidationError('Choose valid inventory buckets.');
  const touchesWorkflow = WORKFLOW_BUCKETS.includes(line.sourceBucket) || WORKFLOW_BUCKETS.includes(line.destinationBucket);
  if (touchesWorkflow && !access.declaredOtherCorrection) {
    throw new DomainError(
      'Booked, Outgoing transit, Complete, In air and Lost in air are controlled by orders and purchases. Change the adjustment type to "Other correction" to move stock out of or into them.',
      'WORKFLOW_BUCKET_LOCKED',
    );
  }
  if (touchesWorkflow && !access.canOverride) {
    throw new ForbiddenError('Only a user with the "inventory.override" permission can correct a workflow bucket.');
  }
}

/**
 * Whether this user may post an other correction that reaches a workflow bucket.
 * It is the same override right that governs negative stock, because it lets a
 * human overrule the documents that normally account for those units.
 */
export function canOverrideWorkflowBuckets(user: SessionUser): boolean {
  return user.isAdministrator || user.permissions.has('inventory.override');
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
  for (const line of input.lines) {
    assertLineScope(line, {
      canOverride: canOverrideWorkflowBuckets(user),
      declaredOtherCorrection: input.reasonKind === 'OTHER',
    });
  }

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
      createdById: true,
      reasonKind: true,
      lines: { orderBy: { position: 'asc' }, select: { id: true, stockItemId: true, sourceBucket: true, destinationBucket: true, quantity: true, reason: true } },
    },
  });
  if (!adjustment) throw new NotFoundError('Adjustment');
  if (adjustment.status !== 'DRAFT') throw new DomainError('Only a draft adjustment can be posted.', 'INVALID_STATUS');
  /*
   * §5.4: a draft is reviewed before it lands, and the person who wrote it is
   * never the person who approves it. Approval is recorded on the document; a
   * one-person store still needs a second pair of eyes, so the check is on the
   * ids, not on the permission alone.
   */
  if (adjustment.createdById === user.id && !user.isAdministrator) {
    throw new ForbiddenError('The person who created an adjustment cannot approve it. Ask a colleague to post it.');
  }
  if (adjustment.lines.length === 0) throw new ValidationError('Add at least one adjustment line before posting.');
  /*
   * The workflow-bucket rule is re-checked here, not only at creation: a draft
   * can outlive the person who wrote it, and posting is when the stock actually
   * moves (policy §5.3).
   */
  for (const line of adjustment.lines) {
    assertLineScope(
      { stockItemId: line.stockItemId, sourceBucket: line.sourceBucket, destinationBucket: line.destinationBucket, quantity: line.quantity, reason: line.reason },
      { canOverride: canOverrideWorkflowBuckets(user), declaredOtherCorrection: adjustment.reasonKind === 'OTHER' },
    );
  }

  const movements = adjustment.lines.map((line) => ({
    stockItemId: line.stockItemId,
    sourceBucket: line.sourceBucket,
    destinationBucket: line.destinationBucket,
    sourceStoreId: BUCKET_SCOPE[line.sourceBucket] === 'store' ? adjustment.storeId : null,
    destinationStoreId: BUCKET_SCOPE[line.destinationBucket] === 'store' ? adjustment.storeId : null,
    quantity: line.quantity,
    type: 'INVENTORY_ADJUSTMENT' as const,
    referenceType: 'ADJUSTMENT' as const,
    referenceId: adjustment.id,
    referenceNumber: adjustment.code,
    adjustmentLineId: line.id,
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
    data: {
      status: 'POSTED',
      postedAt: new Date(),
      postedById: user.id,
      postedByName: user.name,
      approvedAt: new Date(),
      approvedById: user.id,
      approvedByName: user.name,
      version: { increment: 1 },
    },
  });
  if (claimed.count !== 1) throw new VersionConflictError('adjustment');
}

/**
 * Edits a draft (policy §5.4). A draft holds no stock, so its header and lines
 * can still change — but only while it is still a draft. The same bucket and
 * workflow rules apply as at creation. Posted adjustments are never edited.
 */
export async function updateAdjustmentDraft(
  user: SessionUser,
  input: {
    adjustmentId: string;
    expectedVersion: number;
    reasonKind: AdjustmentReasonKind;
    reason: string;
    note?: string | null;
    adjustmentDate?: string | null;
    lines: AdjustmentLineInput[];
  },
): Promise<void> {
  requireAdjust(user);
  if (input.reason.trim().length < 5) throw new ValidationError('Describe the reason (at least 5 characters).', { reason: ['Too short'] });
  if (input.lines.length === 0) throw new ValidationError('Add at least one adjustment line.');
  for (const line of input.lines) {
    assertLineScope(line, { canOverride: canOverrideWorkflowBuckets(user), declaredOtherCorrection: input.reasonKind === 'OTHER' });
  }
  await withTransaction(async (tx) => {
    const adjustment = await tx.inventoryAdjustment.findUnique({
      where: { id: input.adjustmentId },
      select: { id: true, code: true, storeId: true, status: true, version: true, createdById: true },
    });
    if (!adjustment) throw new NotFoundError('Adjustment');
    if (!canAccessStore(user, adjustment.storeId)) throw new ForbiddenError('You do not have access to that store.');
    if (adjustment.status !== 'DRAFT') throw new DomainError('Only a draft adjustment can be edited.', 'INVALID_STATUS');
    if (adjustment.version !== input.expectedVersion) throw new VersionConflictError('adjustment');
    if (adjustment.createdById !== user.id && !user.isAdministrator) {
      throw new ForbiddenError('Only the person who wrote a draft (or an administrator) can edit it.');
    }

    const items = await tx.stockItem.findMany({
      where: { id: { in: input.lines.map((line) => line.stockItemId) }, isActive: true },
      select: { id: true },
    });
    if (items.length !== new Set(input.lines.map((line) => line.stockItemId)).size) {
      throw new ValidationError('One or more items are no longer available.');
    }

    await tx.inventoryAdjustmentLine.deleteMany({ where: { adjustmentId: adjustment.id } });
    await tx.inventoryAdjustment.update({
      where: { id: adjustment.id },
      data: {
        adjustmentDate: input.adjustmentDate ? parseBusinessDate(input.adjustmentDate) : undefined,
        reasonKind: input.reasonKind,
        reason: input.reason,
        note: input.note ?? null,
        version: { increment: 1 },
        lines: {
          create: input.lines.map((line, index) => ({
            stockItemId: line.stockItemId,
            sourceBucket: line.sourceBucket,
            destinationBucket: line.destinationBucket,
            storeId: BUCKET_SCOPE[line.destinationBucket] === 'store' || BUCKET_SCOPE[line.sourceBucket] === 'store' ? adjustment.storeId : null,
            quantity: line.quantity,
            reason: line.reason ?? null,
            position: index,
          })),
        },
      },
    });
    await recordActivity(tx, user, {
      module: 'inventory',
      action: 'ADJUSTMENT_DRAFT_EDITED',
      entityType: 'InventoryAdjustment',
      entityId: adjustment.id,
      entityRef: adjustment.code,
      storeId: adjustment.storeId,
      afterData: { lines: input.lines.length },
    });
  });
}

/**
 * Deletes a draft (policy §5.4). It never posted a movement, so nothing in the
 * ledger changes. A posted adjustment can only be reversed.
 */
export async function deleteAdjustmentDraft(user: SessionUser, adjustmentId: string): Promise<void> {
  requireAdjust(user);
  await withTransaction(async (tx) => {
    const adjustment = await tx.inventoryAdjustment.findUnique({
      where: { id: adjustmentId },
      select: { id: true, code: true, storeId: true, status: true, createdById: true },
    });
    if (!adjustment) throw new NotFoundError('Adjustment');
    if (!canAccessStore(user, adjustment.storeId)) throw new ForbiddenError('You do not have access to that store.');
    if (adjustment.status !== 'DRAFT') throw new DomainError('Only a draft adjustment can be deleted. Reverse a posted adjustment instead.', 'INVALID_STATUS');
    if (adjustment.createdById !== user.id && !user.isAdministrator) {
      throw new ForbiddenError('Only the person who wrote a draft (or an administrator) can delete it.');
    }
    const movement = await tx.inventoryMovement.findFirst({
      where: { referenceType: 'ADJUSTMENT', referenceId: adjustment.id },
      select: { id: true },
    });
    if (movement) throw new ConflictError('This draft already has ledger movements and cannot be deleted.');
    await tx.inventoryAdjustment.delete({ where: { id: adjustment.id } });
    await recordActivity(tx, user, {
      module: 'inventory',
      action: 'ADJUSTMENT_DRAFT_DELETED',
      entityType: 'InventoryAdjustment',
      entityId: adjustment.id,
      entityRef: adjustment.code,
      storeId: adjustment.storeId,
    });
  });
}

/**
 * Posts a draft that someone else prepared (§5.4). This is the reviewing half of
 * the workflow: the creator posts their own draft only when they are not subject
 * to review (an administrator), otherwise a second person posts and approves it.
 */
export async function approveAdjustment(user: SessionUser, adjustmentId: string): Promise<void> {
  if (!user.isAdministrator && !user.permissions.has('inventory.adjust.approve')) {
    throw new ForbiddenError('You need the "inventory.adjust.approve" permission to approve an adjustment.');
  }
  await withTransaction(async (tx) => {
    const adjustment = await tx.inventoryAdjustment.findUnique({ where: { id: adjustmentId }, select: { storeId: true, code: true, createdById: true } });
    if (!adjustment) throw new NotFoundError('Adjustment');
    if (!canAccessStore(user, adjustment.storeId)) throw new ForbiddenError('You do not have access to that store.');
    if (adjustment.createdById === user.id) {
      throw new DomainError('You cannot approve your own adjustment.', 'SELF_APPROVAL');
    }
    await postAdjustmentTx(tx, user, adjustmentId);
    await recordActivity(tx, user, {
      module: 'inventory',
      action: 'ADJUSTMENT_APPROVED',
      entityType: 'InventoryAdjustment',
      entityId: adjustmentId,
      entityRef: adjustment.code,
      storeId: adjustment.storeId,
    });
  });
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
  if (!user.isAdministrator && !user.permissions.has('inventory.adjust.reverse')) {
    throw new ForbiddenError('You need the "inventory.adjust.reverse" permission to reverse an adjustment.');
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
        version: true,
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
          { referenceType: 'ADJUSTMENT', referenceId: adjustment.id, reversesMovementId: null },
        ],
      },
      select: {
        id: true,
        stockItemId: true,
        sourceBucket: true,
        destinationBucket: true,
        sourceStoreId: true,
        destinationStoreId: true,
        quantity: true,
        reversesMovementId: true,
        adjustmentLineId: true,
        referenceType: true,
        referenceId: true,
        referenceNumber: true,
      },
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

    /*
     * §5.5: the compensating movements point at the reversal document's lines so
     * the reversal reads as its own document, while `reversesMovementId` keeps
     * the link back to the movement that was undone (§2.2). The originals are
     * untouched.
     */
    const reversalLines = await tx.inventoryAdjustmentLine.findMany({ where: { adjustmentId: reversal.id }, orderBy: { position: 'asc' }, select: { id: true } });
    const reversalLineByOriginal = new Map(
      adjustment.lines.map((line, index) => [line.id, reversalLines[index]?.id]),
    );
    const movementIdsByReversalLine = new Map<string, string[]>();
    for (const movement of movementRows) {
      const reversalLineId = reversalLineByOriginal.get(movement.adjustmentLineId ?? '');
      if (!reversalLineId) throw new ConflictError('An original adjustment movement is missing its line reference.');
      const applied = await reverseMovements(
        tx,
        [movement],
        {
          reason: `Adjustment ${adjustment.code} reversed: ${input.reason}`,
          adjustmentLineId: reversalLineId,
          operationId: reversal.id,
        },
        { actorId: user.id, actorName: user.name, referenceLabel: reversal.code },
      );
      const movementId = applied[0]?.movementId;
      if (!movementId) throw new ConflictError('An adjustment reversal movement was not posted.');
      const movementIds = movementIdsByReversalLine.get(reversalLineId) ?? [];
      movementIds.push(movementId);
      movementIdsByReversalLine.set(reversalLineId, movementIds);
    }

    for (const line of reversalLines) {
      await tx.inventoryAdjustmentLine.update({
        where: { id: line.id },
        data: { movementIds: movementIdsByReversalLine.get(line.id) ?? [] },
      });
    }

    const claimed = await tx.inventoryAdjustment.updateMany({
      where: { id: adjustment.id, status: 'POSTED', version: adjustment.version },
      data: { status: 'REVERSED', reversedAt: new Date(), reversedById: user.id, reversedByName: user.name, reversalReason: input.reason, version: { increment: 1 } },
    });
    if (claimed.count !== 1) throw new VersionConflictError('adjustment');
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
        { code: { contains: params.q, mode: 'insensitive' } },
        { reason: { contains: params.q, mode: 'insensitive' } },
        { lines: { some: { stockItem: { is: { OR: [{ sku: { contains: params.q, mode: 'insensitive' } }, { title: { contains: params.q, mode: 'insensitive' } }] } } } } },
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
        approvedByName: true,
        createdById: true,
        createdByName: true,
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
