import 'server-only';

import type { AdjustmentReasonKind, InventoryMovement, Prisma, StockBucket } from '@prisma/client';
import { DomainError, ValidationError } from '@/lib/errors';
import { prisma, type Tx } from '@/lib/db';
import { withTransaction } from '@/lib/db-utils';
import { nextDocumentNumber } from '@/lib/documents';
import { recordActivity } from '@/lib/activity';
import { reserveIdempotencyKey } from '@/lib/idempotency';
import { applyStockMovements } from '@/features/inventory/service';
import type { SessionUser } from '@/lib/auth/session';

export { ADJUSTMENT_REASON_LABELS, ADJUSTABLE_BUCKETS } from '@/features/inventory/adjustment-constants';

export type AdjustmentInput = {
  storeId: string;
  stockItemId: string;
  bucket: StockBucket;
  direction: 1 | -1;
  quantity: number;
  reasonKind: AdjustmentReasonKind;
  reason: string;
  note?: string | null;
  allowNegative?: boolean;
  /** Required with the inventory.override checkbox, and stored on the record. */
  overrideReason?: string | null;
  idempotencyKey?: string | null;
};

/**
 * Records one manual stock correction: writes an InventoryAdjustment document,
 * appends the immutable ledger row through `applyStockMovements` and records the
 * activity entry — all in one transaction. Negative outcomes follow the ledger
 * rules (blocked unless an administrator overrides), so an adjustment can never
 * quietly hide a stock loss.
 */
export async function createAdjustment(user: SessionUser, input: AdjustmentInput): Promise<{ id: string; code: string }> {
  if (input.quantity <= 0) throw new ValidationError('Enter a quantity greater than zero.', { quantity: ['Must be greater than zero'] });
  if (!Number.isInteger(input.quantity)) throw new ValidationError('Quantity must be a whole number.', { quantity: ['Whole numbers only'] });
  if (input.reason.trim().length < 5) throw new ValidationError('Describe the reason (at least 5 characters).', { reason: ['Too short'] });
  if (input.reasonKind === 'OTHER' && input.reason.trim().length < 10) {
    throw new ValidationError('For "Other" please enter a fuller explanation (10+ characters).', { reason: ['Too short'] });
  }
  if (input.direction === -1 && input.allowNegative && input.reasonKind !== 'STOCK_COUNT') {
    throw new ValidationError('Only a stock count correction can push a bucket negative.');
  }

  return withTransaction(async (tx) => {
    await reserveIdempotencyKey(tx, input.idempotencyKey, 'inventory.adjust');

    const item = await tx.stockItem.findFirst({
      where: { id: input.stockItemId, isActive: true },
      select: { id: true, sku: true, title: true, variantLabel: true },
    });
    if (!item) throw new ValidationError('Choose an active stock item.', { stockItemId: ['Item not found'] });

    const store = await tx.store.findUnique({ where: { id: input.storeId }, select: { id: true, isActive: true, name: true } });
    if (!store || !store.isActive) throw new ValidationError('Choose an active store.', { storeId: ['Store not found'] });

    const code = await nextDocumentNumber(tx, 'ADJUSTMENT');
    const signedQuantity = input.quantity * input.direction;
    const movementType = input.direction === 1
      ? 'ADJUSTMENT_IN'
      : input.reasonKind === 'WRITE_OFF'
        ? 'DAMAGE_WRITE_OFF'
        : 'ADJUSTMENT_OUT';

    // Spec 4.3: a decrease that would leave available stock below zero (that is,
    // On-hand under the reserved quantity) is blocked unless the user holds
    // inventory.override and gives an explicit reason for it.
    if (input.direction === -1 && input.bucket === 'SELLABLE') {
      const balance = await tx.inventoryStockBalance.findUnique({
        where: { stockItemId_storeId: { stockItemId: input.stockItemId, storeId: input.storeId } },
        select: { onHand: true, reserved: true },
      });
      const onHand = balance?.onHand ?? 0;
      const reserved = balance?.reserved ?? 0;
      if (onHand - input.quantity < reserved) {
        if (!input.allowNegative) {
          throw new DomainError('Reserved stock exceeds the resulting On-hand quantity.', 'RESERVED_EXCEEDS');
        }
        if (!input.overrideReason || input.overrideReason.trim().length < 5) {
          throw new ValidationError('An override reason is required (at least 5 characters).', { overrideReason: ['Provide a reason'] });
        }
      }
    }

    const balanceBefore = await readBucket(tx, input.stockItemId, input.storeId, input.bucket);
    const adjustment = await tx.inventoryAdjustment.create({
      data: {
        code,
        stockItemId: input.stockItemId,
        storeId: input.storeId,
        bucket: input.bucket,
        direction: input.direction,
        quantity: input.quantity,
        reasonKind: input.reasonKind,
        reason: input.reason,
        note: input.note ?? null,
        onHandBefore: balanceBefore,
        onHandAfter: balanceBefore,
        isOverride: Boolean(input.allowNegative),
        overrideReason: input.allowNegative ? (input.overrideReason ?? null) : null,
        actorId: user.id,
        actorName: user.name,
        idempotencyKey: input.idempotencyKey ?? null,
      },
      select: { id: true, code: true },
    });

    const [applied] = await applyStockMovements(
      tx,
      [
        {
          stockItemId: input.stockItemId,
          storeId: input.storeId,
          bucket: input.bucket,
          quantity: signedQuantity,
          type: movementType,
          referenceType: 'InventoryAdjustment',
          referenceId: adjustment.id,
          referenceNumber: code,
          reason: input.reason,
          note: input.note ?? null,
          allowNegative: Boolean(input.allowNegative),
        },
      ],
      { actorId: user.id, actorName: user.name, referenceLabel: code },
    );

    await tx.inventoryAdjustment.update({
      where: { id: adjustment.id },
      data: { onHandAfter: applied?.balanceAfter ?? balanceBefore, onHandBefore: balanceBefore },
    });
    if (input.idempotencyKey) {
      await tx.idempotencyKey.updateMany({ where: { key: input.idempotencyKey }, data: { resultRef: adjustment.id } });
    }
    await recordActivity(tx, user, {
      module: 'inventory',
      action: input.allowNegative ? 'STOCK_ADJUSTED_OVERRIDE' : 'STOCK_ADJUSTED',
      entityType: 'InventoryAdjustment',
      entityId: adjustment.id,
      entityRef: code,
      storeId: input.storeId,
      reason: input.reason,
      beforeData: { bucket: input.bucket, quantity: balanceBefore },
      afterData: { bucket: input.bucket, quantity: applied?.balanceAfter ?? balanceBefore, item: `${item.title} ${item.sku}` },
    });
    return adjustment;
  });
}

/** Current quantity of one bucket, using the same row the ledger will lock. */
async function readBucket(tx: Tx, stockItemId: string, storeId: string, bucket: StockBucket): Promise<number> {
  const row = await tx.inventoryStockBalance.findUnique({
    where: { stockItemId_storeId: { stockItemId, storeId } },
    select: { onHand: true, damaged: true, pendingInspection: true },
  });
  if (!row) return 0;
  if (bucket === 'SELLABLE') return row.onHand;
  if (bucket === 'DAMAGED') return row.damaged;
  return row.pendingInspection;
}

/** Adjustment history plus the ledger rows they produced, newest first. */
export async function listAdjustments(params: { storeId: string | null; q?: string; bucket?: string; page: number; pageSize: number }) {
  const conditions: Prisma.InventoryAdjustmentWhereInput[] = [];
  if (params.storeId) conditions.push({ storeId: params.storeId });
  if (params.bucket) conditions.push({ bucket: params.bucket as StockBucket });
  if (params.q) {
    conditions.push({
      OR: [
        { code: { contains: params.q } },
        { reason: { contains: params.q } },
        { stockItemId: { in: await matchingStockItemIds(params.q) } },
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
        stockItemId: true,
        bucket: true,
        direction: true,
        quantity: true,
        reasonKind: true,
        reason: true,
        onHandBefore: true,
        onHandAfter: true,
        isOverride: true,
        actorName: true,
        createdAt: true,
        store: { select: { name: true } },
      },
    }),
    prisma.inventoryAdjustment.count({ where }),
  ]);
  // InventoryAdjustment keeps ids only (no Prisma relation to the catalogue, so
  // deleted products never take their audit trail with them). Resolve the
  // snapshots in one query for display.
  const stockItems = await prisma.stockItem.findMany({
    where: { id: { in: rows.map((row) => row.stockItemId) } },
    select: { id: true, sku: true, title: true, variantLabel: true },
  });
  const byId = new Map(stockItems.map((item) => [item.id, item]));
  return {
    total,
    rows: rows.map((row) => ({
      ...row,
      stockItem: byId.get(row.stockItemId) ?? { id: row.stockItemId, sku: '—', title: 'Removed item', variantLabel: null },
    })),
  };
}

async function matchingStockItemIds(q: string): Promise<string[]> {
  const items = await prisma.stockItem.findMany({
    where: { OR: [{ sku: { contains: q } }, { title: { contains: q } }] },
    select: { id: true },
    take: 200,
  });
  return items.map((item) => item.id);
}

/** Ledger rows for a stock item, used by the inventory detail drawer. */
export async function recentMovements(stockItemId: string, storeId: string, take = 10): Promise<InventoryMovement[]> {
  return prisma.inventoryMovement.findMany({
    where: { stockItemId, storeId },
    orderBy: { createdAt: 'desc' },
    take,
  });
}

/** Nothing may reference a missing adjustment: guard used by future edits. */
export async function getAdjustment(id: string) {
  const adjustment = await prisma.inventoryAdjustment.findUnique({
    where: { id },
    include: { store: { select: { name: true } } },
  });
  if (!adjustment) throw new DomainError('Adjustment not found.', 'NOT_FOUND');
  return adjustment;
}
