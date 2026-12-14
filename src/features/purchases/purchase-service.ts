import 'server-only';

import { Prisma } from '@prisma/client';
import type { Purchase, PurchaseStatus } from '@prisma/client';
import { prisma, type Tx } from '@/lib/db';
import { withTransaction } from '@/lib/db-utils';
import { DomainError, NotFoundError, ValidationError, VersionConflictError } from '@/lib/errors';
import { nextDocumentNumber } from '@/lib/documents';
import { reserveIdempotencyKey } from '@/lib/idempotency';
import { recordActivity } from '@/lib/activity';
import { dec } from '@/lib/money';
import { parseBusinessDate } from '@/lib/dates';
import { postMovements, type MovementActor } from '@/features/inventory/movement-service';
import { actorFromUser } from '@/features/orders/transition-service';
import type { SessionUser } from '@/lib/auth/session';
import { assertPermission, assertStoreAccess } from '@/lib/authz';

/**
 * Purchasing.
 *
 * Invariant per line: ordered = received + pending + lost.
 *
 * Movements:
 *   creation      NULL -> IN_AIR            (business-wide)
 *   receipt       IN_AIR -> store ON_HAND   (per receiving store)
 *   completion    IN_AIR -> LOST_IN_AIR     (each line's pending quantity)
 *
 * Purchase lines carry a historical unit cost. Receiving never writes that cost
 * back to the variant: cost changes are a separate, explicit catalogue action.
 */

export type PurchaseLineSnapshot = {
  variantId: string;
  quantity: number;
  unitCost: string | null;
};

export type CreatePurchaseInput = {
  vendorId?: string | null;
  vendorName: string;
  purchaseDate?: string;
  invoiceNo?: string | null;
  note?: string | null;
  lines: PurchaseLineSnapshot[];
  idempotencyKey?: string;
};

export type PurchaseListRow = Purchase & {
  store: { id: string; name: string } | null;
  lines: Array<{
    orderedQuantity: number;
    receivedQuantity: number;
    lostQuantity: number;
    unitCost: Prisma.Decimal | null;
  }>;
  _count: { lines: number; receipts: number };
};

export async function listPurchases(filters: {
  status?: string;
  vendorId?: string;
  q?: string;
  page?: number;
  pageSize?: number;
}): Promise<{ rows: PurchaseListRow[]; total: number; page: number; pageSize: number }> {
  const page = Math.max(1, filters.page ?? 1);
  const pageSize = Math.min(100, Math.max(10, filters.pageSize ?? 25));
  const where: Prisma.PurchaseWhereInput = {};
  if (filters.status) where.status = filters.status as PurchaseStatus;
  if (filters.vendorId) where.vendorId = filters.vendorId;
  if (filters.q) {
    const q = filters.q.trim();
    where.OR = [{ code: { contains: q } }, { vendorName: { contains: q } }, { invoiceNo: { contains: q } }];
  }
  const [rows, total] = await Promise.all([
    prisma.purchase.findMany({
      where,
      include: {
        store: { select: { id: true, name: true } },
        lines: { select: { orderedQuantity: true, receivedQuantity: true, lostQuantity: true, unitCost: true } },
        _count: { select: { lines: true, receipts: true } },
      },
      orderBy: [{ createdAt: 'desc' }],
      skip: (page - 1) * pageSize,
      take: pageSize,
    }),
    prisma.purchase.count({ where }),
  ]);
  return { rows, total, page, pageSize };
}

export type PurchaseDetail = Prisma.PurchaseGetPayload<{
  include: {
    vendor: true;
    store: true;
    lines: {
      include: {
        variant: {
          select: {
            id: true;
            sku: true;
            label: true;
            imageUrl: true;
            product: { select: { id: true; title: true; primaryImage: true } };
          };
        };
      };
    };
    receipts: { include: { store: true; lines: true } };
  };
}>;

export async function getPurchaseDetail(purchaseId: string): Promise<PurchaseDetail> {
  const purchase = await prisma.purchase.findUnique({
    where: { id: purchaseId },
    include: {
      vendor: true,
      store: true,
      lines: {
        orderBy: { position: 'asc' },
        include: {
          variant: {
            select: {
              id: true,
              sku: true,
              label: true,
              imageUrl: true,
              product: { select: { id: true, title: true, primaryImage: true } },
            },
          },
        },
      },
      receipts: { orderBy: { receivedAt: 'asc' }, include: { store: true, lines: true } },
    },
  });
  if (!purchase) throw new NotFoundError('Purchase');
  return purchase;
}

export async function createPurchase(user: SessionUser, input: CreatePurchaseInput): Promise<{ id: string; code: string }> {
  assertPermission(user, 'purchases.create');
  const actor = actorFromUser(user);
  return withTransaction(async (tx) => {
    await reserveIdempotencyKey(tx, input.idempotencyKey, 'purchase.create');
    const lines = input.lines.filter((line) => line.quantity > 0);
    if (lines.length === 0) throw new ValidationError('Add at least one line with a quantity.', { lines: ['Add at least one line'] });
    if (new Set(lines.map((line) => line.variantId)).size !== lines.length) {
      throw new ValidationError('The same variant appears twice. Combine the quantities into one line.', { lines: ['Duplicate variant'] });
    }
    if (!input.vendorName.trim()) throw new ValidationError('Enter the vendor name.', { vendorName: ['Enter the vendor name'] });

    const variants = await tx.productVariant.findMany({
      where: { id: { in: lines.map((line) => line.variantId) } },
      select: { id: true, sku: true, label: true, purchaseCost: true, product: { select: { title: true } } },
    });
    if (variants.length !== lines.length) throw new ValidationError('One or more variants no longer exist.');

    const code = await nextDocumentNumber(tx, 'PURCHASE');
    const purchase = await tx.purchase.create({
      data: {
        code,
        vendorId: input.vendorId || null,
        vendorName: input.vendorName.trim(),
        purchaseDate: input.purchaseDate ? parseBusinessDate(input.purchaseDate) : new Date(),
        invoiceNo: input.invoiceNo?.trim() || null,
        note: input.note?.trim() || null,
        status: 'PENDING',
        createdById: user.id,
        createdByName: user.name,
        idempotencyKey: input.idempotencyKey ?? null,
        lines: {
          create: lines.map((line, index) => {
            const variant = variants.find((candidate) => candidate.id === line.variantId)!;
            return {
              variantId: line.variantId,
              orderedQuantity: line.quantity,
              // Historical purchase-time cost. Defaults to the variant's
              // current cost for convenience; never written back.
              unitCost: line.unitCost ? dec(line.unitCost) : variant.purchaseCost,
              snapshotTitle: variant.product.title,
              snapshotVariantLabel: variant.label,
              snapshotSku: variant.sku,
              position: index,
            };
          }),
        },
      },
      select: { id: true, code: true },
    });

    await postMovements(
      tx,
      lines.map((line) => ({
        variantId: line.variantId,
        from: { bucket: 'NULL' as const, storeId: null },
        to: { bucket: 'IN_AIR' as const, storeId: null },
        quantity: line.quantity,
        referenceType: 'PURCHASE' as const,
        referenceId: purchase.id,
        referenceNumber: purchase.code,
        reason: 'Purchase created: ordered from vendor',
      })),
      actor,
    );

    if (input.idempotencyKey) {
      await tx.idempotencyKey.updateMany({ where: { key: input.idempotencyKey }, data: { resultRef: purchase.id } });
    }
    await recordActivity(tx, user, {
      module: 'purchases',
      action: 'PURCHASE_CREATED',
      entityType: 'Purchase',
      entityId: purchase.id,
      entityRef: purchase.code,
      afterData: { lines: lines.length, vendor: input.vendorName },
    });
    return purchase;
  });
}

/** Edits a purchase header and pending lines while nothing has been received. */
export async function updatePurchase(
  user: SessionUser,
  input: { purchaseId: string; expectedVersion?: number; vendorName?: string; invoiceNo?: string | null; purchaseDate?: string; note?: string | null },
): Promise<void> {
  await withTransaction(async (tx) => {
    const purchase = await tx.purchase.findUnique({
      where: { id: input.purchaseId },
      include: { lines: { select: { receivedQuantity: true, lostQuantity: true } }, receipts: { select: { id: true } } },
    });
    if (!purchase) throw new NotFoundError('Purchase');
    if (input.expectedVersion !== undefined && purchase.version !== input.expectedVersion) throw new VersionConflictError('purchase');
    if (purchase.status === 'COMPLETE') throw new DomainError('A completed purchase cannot be edited.', 'INVALID_STATUS');
    if (purchase.receipts.length > 0 || purchase.lines.some((line) => line.receivedQuantity > 0 || line.lostQuantity > 0)) {
      throw new DomainError('This purchase has receipts. Corrections need an adjustment, not an edit.', 'HAS_RECEIPTS');
    }
    await tx.purchase.update({
      where: { id: purchase.id },
      data: {
        vendorName: input.vendorName?.trim() || undefined,
        invoiceNo: input.invoiceNo === undefined ? undefined : input.invoiceNo?.trim() || null,
        purchaseDate: input.purchaseDate ? parseBusinessDate(input.purchaseDate) : undefined,
        note: input.note === undefined ? undefined : input.note?.trim() || null,
        version: { increment: 1 },
      },
    });
    await recordActivity(tx, user, {
      module: 'purchases',
      action: 'PURCHASE_UPDATED',
      entityType: 'Purchase',
      entityId: purchase.id,
      entityRef: purchase.code,
    });
  });
}

export type ReceivePurchaseInput = {
  purchaseId: string;
  storeId: string;
  receivedAt?: string;
  note?: string | null;
  lines: Array<{ purchaseLineId: string; quantity: number; unitCost?: string | null }>;
  idempotencyKey?: string;
};

export type ReceiveResult = { receiptId: string; code: string; status: PurchaseStatus };

export async function receivePurchase(user: SessionUser, input: ReceivePurchaseInput): Promise<ReceiveResult> {
  assertPermission(user, 'purchases.receive');
  assertStoreAccess(user, input.storeId);
  const actor = actorFromUser(user);
  return withTransaction(async (tx) => {
    await reserveIdempotencyKey(tx, input.idempotencyKey, 'purchase.receive');
    const store = await tx.store.findUnique({ where: { id: input.storeId }, select: { id: true, isActive: true } });
    if (!store || !store.isActive) throw new ValidationError('Choose an active receiving store.', { storeId: ['Choose an active store'] });

    const purchaseRows = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM Purchase WHERE id = ${input.purchaseId} FOR UPDATE
    `;
    if (!purchaseRows[0]) throw new NotFoundError('Purchase');
    const purchase = await tx.purchase.findUnique({ where: { id: input.purchaseId }, include: { lines: true } });
    if (!purchase) throw new NotFoundError('Purchase');
    if (purchase.status === 'COMPLETE') throw new DomainError('This purchase is already complete.', 'INVALID_STATUS');

    const requested = input.lines.filter((line) => line.quantity > 0);
    if (requested.length === 0) throw new ValidationError('Enter at least one received quantity.', { lines: ['Enter a quantity'] });
    if (new Set(requested.map((line) => line.purchaseLineId)).size !== requested.length) {
      throw new ValidationError('A line appears twice in the receipt.');
    }

    const receiptLines = requested.map((line) => {
      const purchaseLine = purchase.lines.find((candidate) => candidate.id === line.purchaseLineId);
      if (!purchaseLine) throw new ValidationError('One of the receipt lines no longer belongs to this purchase.');
      const pending = purchaseLine.orderedQuantity - purchaseLine.receivedQuantity - purchaseLine.lostQuantity;
      if (line.quantity > pending) {
        throw new DomainError(
          `Receiving ${line.quantity} would exceed the ${pending} still pending on ${purchaseLine.snapshotSku}. Receiving more than ordered is not supported.`,
          'OVER_RECEIPT',
        );
      }
      return {
        purchaseLine,
        quantity: line.quantity,
        unitCost: line.unitCost ? dec(line.unitCost) : purchaseLine.unitCost,
      };
    });

    const code = await nextDocumentNumber(tx, 'RECEIPT');
    const receipt = await tx.purchaseReceipt.create({
      data: {
        code,
        purchaseId: purchase.id,
        storeId: input.storeId,
        receivedAt: input.receivedAt ? parseBusinessDate(input.receivedAt) : new Date(),
        note: input.note?.trim() || null,
        receivedById: user.id,
        receivedByName: user.name,
        idempotencyKey: input.idempotencyKey ?? null,
        lines: {
          create: receiptLines.map((line) => ({
            purchaseLineId: line.purchaseLine.id,
            variantId: line.purchaseLine.variantId,
            quantity: line.quantity,
            unitCost: line.unitCost,
            snapshotTitle: line.purchaseLine.snapshotTitle,
            snapshotSku: line.purchaseLine.snapshotSku,
          })),
        },
      },
      select: { id: true, code: true },
    });

    await postMovements(
      tx,
      receiptLines.map((line) => ({
        variantId: line.purchaseLine.variantId,
        from: { bucket: 'IN_AIR' as const, storeId: null },
        to: { bucket: 'ON_HAND' as const, storeId: input.storeId },
        quantity: line.quantity,
        referenceType: 'PURCHASE_RECEIPT' as const,
        referenceId: receipt.id,
        referenceNumber: receipt.code,
        referenceLineId: line.purchaseLine.id,
        reason: `Purchase ${purchase.code} received`,
      })),
      actor,
    );

    for (const line of receiptLines) {
      await tx.purchaseLine.update({
        where: { id: line.purchaseLine.id },
        data: { receivedQuantity: { increment: line.quantity } },
      });
    }

    const refreshedLines = await tx.purchaseLine.findMany({ where: { purchaseId: purchase.id } });
    const allReceived = refreshedLines.every((line) => line.receivedQuantity + line.lostQuantity >= line.orderedQuantity);
    const anyReceived = refreshedLines.some((line) => line.receivedQuantity > 0 || line.lostQuantity > 0);
    const status: PurchaseStatus = allReceived ? 'COMPLETE' : anyReceived ? 'PARTIALLY_RECEIVED' : 'PENDING';
    await tx.purchase.update({
      where: { id: purchase.id },
      data: {
        status,
        version: { increment: 1 },
        ...(allReceived ? { completedAt: new Date(), completedById: user.id, completedByName: user.name } : {}),
      },
    });

    if (input.idempotencyKey) {
      await tx.idempotencyKey.updateMany({ where: { key: input.idempotencyKey }, data: { resultRef: receipt.id } });
    }
    await recordActivity(tx, user, {
      module: 'purchases',
      action: 'PURCHASE_RECEIVED',
      entityType: 'PurchaseReceipt',
      entityId: receipt.id,
      entityRef: receipt.code,
      storeId: input.storeId,
      afterData: { purchase: purchase.code, lines: receiptLines.length, status },
    });
    return { receiptId: receipt.id, code: receipt.code, status };
  });
}

export type CompletePurchaseResult = { status: PurchaseStatus; lostQuantity: number };

/**
 * Completes a purchase: every pending line quantity moves from IN_AIR to
 * LOST_IN_AIR with a movement row, in one idempotent transaction.
 */
export async function completePurchase(
  user: SessionUser,
  input: { purchaseId: string; reason?: string | null },
): Promise<CompletePurchaseResult> {
  assertPermission(user, 'purchases.complete');
  const actor = actorFromUser(user);
  return withTransaction(async (tx) => {
    const rows = await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM Purchase WHERE id = ${input.purchaseId} FOR UPDATE`;
    if (!rows[0]) throw new NotFoundError('Purchase');
    const purchase = await tx.purchase.findUnique({ where: { id: input.purchaseId }, include: { lines: true } });
    if (!purchase) throw new NotFoundError('Purchase');
    if (purchase.status === 'COMPLETE') {
      // Idempotent: a second completion does nothing and creates no movements.
      return { status: 'COMPLETE' as PurchaseStatus, lostQuantity: 0 };
    }

    const pending = purchase.lines
      .map((line) => ({
        line,
        pending: line.orderedQuantity - line.receivedQuantity - line.lostQuantity,
      }))
      .filter((entry) => entry.pending > 0);

    if (pending.length > 0) {
      await postMovements(
        tx,
        pending.map((entry) => ({
          variantId: entry.line.variantId,
          from: { bucket: 'IN_AIR' as const, storeId: null },
          to: { bucket: 'LOST_IN_AIR' as const, storeId: null },
          quantity: entry.pending,
          referenceType: 'PURCHASE' as const,
          referenceId: purchase.id,
          referenceNumber: purchase.code,
          referenceLineId: entry.line.id,
          reason: input.reason?.trim() || `Purchase ${purchase.code} completed with pending quantity`,
        })),
        actor,
      );
      for (const entry of pending) {
        await tx.purchaseLine.update({ where: { id: entry.line.id }, data: { lostQuantity: { increment: entry.pending } } });
      }
    }

    await tx.purchase.update({
      where: { id: purchase.id },
      data: {
        status: 'COMPLETE',
        completedAt: new Date(),
        completedById: user.id,
        completedByName: user.name,
        version: { increment: 1 },
      },
    });
    const lostQuantity = pending.reduce((sum, entry) => sum + entry.pending, 0);
    await recordActivity(tx, user, {
      module: 'purchases',
      action: 'PURCHASE_COMPLETED',
      entityType: 'Purchase',
      entityId: purchase.id,
      entityRef: purchase.code,
      reason: input.reason || null,
      afterData: { lostQuantity },
    });
    return { status: 'COMPLETE' as PurchaseStatus, lostQuantity };
  });
}

/** Read model: purchase lines with the derived pending quantity. */
export function purchaseLineQuantities(line: { orderedQuantity: number; receivedQuantity: number; lostQuantity: number }): {
  ordered: number;
  received: number;
  pending: number;
  lost: number;
} {
  return {
    ordered: line.orderedQuantity,
    received: line.receivedQuantity,
    pending: line.orderedQuantity - line.receivedQuantity - line.lostQuantity,
    lost: line.lostQuantity,
  };
}

export type { Purchase, MovementActor, Tx };
export const _prismaForTests = prisma;
