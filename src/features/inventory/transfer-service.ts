import 'server-only';

import { Prisma } from '@prisma/client';
import type { Transfer } from '@prisma/client';
import { prisma, type Tx } from '@/lib/db';
import { withTransaction } from '@/lib/db-utils';
import { DomainError, NotFoundError, ValidationError } from '@/lib/errors';
import { nextDocumentNumber } from '@/lib/documents';
import { reserveIdempotencyKey } from '@/lib/idempotency';
import { recordActivity } from '@/lib/activity';
import { parseBusinessDate } from '@/lib/dates';
import { postMovements, reverseMovements } from '@/features/inventory/movement-service';
import { actorFromUser } from '@/features/orders/transition-service';
import type { SessionUser } from '@/lib/auth/session';
import { assertPermission, assertStoreAccess, assertStoresAccess, assertAnyPermission } from '@/lib/authz';

/**
 * Store transfers — immediate, paired movements.
 *
 * There is no requested/dispatched/received workflow. Posting a transfer moves,
 * per line, `from store ON_HAND -> NULL` and `NULL -> to store ON_HAND` in one
 * transaction. The NULL traffic keeps the ledger's conservation law
 * (every store's every bucket must reconcile from zero) while the business-wide
 * total for the variant is unchanged by construction.
 *
 * A posted transfer is immutable; a reversal posts the exact compensating
 * movements and marks the document REVERSED.
 */

export type TransferInput = {
  fromStoreId: string;
  toStoreId: string;
  transferDate?: string;
  note?: string | null;
  lines: Array<{ variantId: string; quantity: number }>;
  idempotencyKey?: string;
};

export async function createTransfer(user: SessionUser, input: TransferInput): Promise<{ id: string; code: string }> {
  assertPermission(user, 'inventory.transfer.create');
  assertStoresAccess(user, [input.fromStoreId, input.toStoreId]);
  const actor = actorFromUser(user);
  return withTransaction(async (tx) => {
    await reserveIdempotencyKey(tx, input.idempotencyKey, 'transfer.create');
    if (input.fromStoreId === input.toStoreId) {
      throw new ValidationError('The source and destination stores must differ.', { toStoreId: ['Choose a different store'] });
    }
    const stores = await tx.store.findMany({ where: { id: { in: [input.fromStoreId, input.toStoreId] } }, select: { id: true, isActive: true } });
    if (stores.length !== 2 || stores.some((store) => !store.isActive)) {
      throw new ValidationError('Both stores must exist and be active.');
    }
    const lines = input.lines.filter((line) => line.quantity > 0);
    if (lines.length === 0) throw new ValidationError('Add at least one line with a quantity.', { lines: ['Add at least one line'] });
    if (new Set(lines.map((line) => line.variantId)).size !== lines.length) {
      throw new ValidationError('The same variant appears twice. Combine the quantities into one line.');
    }
    const variants = await tx.productVariant.findMany({
      where: { id: { in: lines.map((line) => line.variantId) } },
      select: { id: true, sku: true, label: true, product: { select: { title: true } } },
    });
    if (variants.length !== lines.length) throw new ValidationError('One or more variants no longer exist.');

    const code = await nextDocumentNumber(tx, 'TRANSFER');
    const transfer = await tx.transfer.create({
      data: {
        code,
        fromStoreId: input.fromStoreId,
        toStoreId: input.toStoreId,
        transferDate: input.transferDate ? parseBusinessDate(input.transferDate) : new Date(),
        note: input.note?.trim() || null,
        status: 'POSTED',
        createdById: user.id,
        createdByName: user.name,
        idempotencyKey: input.idempotencyKey ?? null,
        lines: {
          create: lines.map((line) => {
            const variant = variants.find((candidate) => candidate.id === line.variantId)!;
            return {
              variantId: line.variantId,
              quantity: line.quantity,
              snapshotTitle: variant.product.title,
              snapshotSku: variant.sku,
              snapshotVariantLabel: variant.label,
            };
          }),
        },
      },
      select: { id: true, code: true },
    });

    await postMovements(
      tx,
      lines.flatMap((line) => [
        {
          variantId: line.variantId,
          from: { bucket: 'ON_HAND' as const, storeId: input.fromStoreId },
          to: { bucket: 'NULL' as const, storeId: null },
          quantity: line.quantity,
          referenceType: 'TRANSFER' as const,
          referenceId: transfer.id,
          referenceNumber: transfer.code,
          reason: `Transfer out to destination store`,
        },
        {
          variantId: line.variantId,
          from: { bucket: 'NULL' as const, storeId: null },
          to: { bucket: 'ON_HAND' as const, storeId: input.toStoreId },
          quantity: line.quantity,
          referenceType: 'TRANSFER' as const,
          referenceId: transfer.id,
          referenceNumber: transfer.code,
          reason: `Transfer in from source store`,
        },
      ]),
      actor,
    );

    if (input.idempotencyKey) {
      await tx.idempotencyKey.updateMany({ where: { key: input.idempotencyKey }, data: { resultRef: transfer.id } });
    }
    await recordActivity(tx, user, {
      module: 'inventory',
      action: 'TRANSFER_POSTED',
      entityType: 'Transfer',
      entityId: transfer.id,
      entityRef: transfer.code,
      storeId: input.fromStoreId,
      afterData: { from: input.fromStoreId, to: input.toStoreId, lines: lines.length },
    });
    return transfer;
  });
}

export async function reverseTransfer(user: SessionUser, input: { transferId: string; reason: string }): Promise<void> {
  assertPermission(user, 'inventory.transfer.reverse');
  const actor = actorFromUser(user);
  if (!input.reason || input.reason.trim().length < 5) {
    throw new ValidationError('A reversal reason of at least 5 characters is required.', { reason: ['Provide a reason'] });
  }
  await withTransaction(async (tx) => {
    const rows = await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM Transfer WHERE id = ${input.transferId} FOR UPDATE`;
    if (!rows[0]) throw new NotFoundError('Transfer');
    const transfer = await tx.transfer.findUnique({ where: { id: input.transferId }, include: { lines: true } });
    if (!transfer) throw new NotFoundError('Transfer');
    if (transfer.status === 'REVERSED') throw new DomainError('This transfer is already reversed.', 'ALREADY_REVERSED');

    const movements = await tx.inventoryMovement.findMany({
      where: { referenceType: 'TRANSFER', referenceId: transfer.id },
      select: { id: true },
    });
    await reverseMovements(tx, movements.map((movement) => movement.id), actor, `Transfer ${transfer.code} reversed: ${input.reason.trim()}`);

    await tx.transfer.update({
      where: { id: transfer.id },
      data: {
        status: 'REVERSED',
        reversedAt: new Date(),
        reversedById: user.id,
        reversedByName: user.name,
        reversalReason: input.reason.trim(),
      },
    });
    await recordActivity(tx, user, {
      module: 'inventory',
      action: 'TRANSFER_REVERSED',
      entityType: 'Transfer',
      entityId: transfer.id,
      entityRef: transfer.code,
      reason: input.reason.trim(),
      storeId: transfer.fromStoreId,
    });
  });
}

export type TransferListRow = Transfer & {
  fromStore: { id: string; name: string };
  toStore: { id: string; name: string };
  _count: { lines: number };
};

export async function listTransfers(filters: {
  storeId?: string | null;
  storeIds?: string[];
  status?: string;
  q?: string;
  page?: number;
  pageSize?: number;
}): Promise<{ rows: TransferListRow[]; total: number; page: number; pageSize: number }> {
  const page = Math.max(1, filters.page ?? 1);
  const pageSize = Math.min(100, Math.max(10, filters.pageSize ?? 25));
  const where: Prisma.TransferWhereInput = {};
  if (filters.storeId) where.OR = [{ fromStoreId: filters.storeId }, { toStoreId: filters.storeId }];
  else if (filters.storeIds && filters.storeIds.length) {
    where.OR = [{ fromStoreId: { in: filters.storeIds } }, { toStoreId: { in: filters.storeIds } }];
  }
  if (filters.status) where.status = filters.status as never;
  if (filters.q) {
    const q = filters.q.trim();
    where.AND = [{ OR: where.OR ? where.OR : [{}] }, { OR: [{ code: { contains: q } }, { note: { contains: q } }] }];
    delete where.OR;
  }
  const [rows, total] = await Promise.all([
    prisma.transfer.findMany({
      where,
      include: { fromStore: { select: { id: true, name: true } }, toStore: { select: { id: true, name: true } }, _count: { select: { lines: true } } },
      orderBy: { createdAt: 'desc' },
      skip: (page - 1) * pageSize,
      take: pageSize,
    }),
    prisma.transfer.count({ where }),
  ]);
  return { rows, total, page, pageSize };
}

export async function getTransferDetail(transferId: string) {
  const transfer = await prisma.transfer.findUnique({
    where: { id: transferId },
    include: {
      fromStore: true,
      toStore: true,
      lines: { include: { variant: { select: { id: true, sku: true, label: true, product: { select: { title: true } } } } } },
    },
  });
  if (!transfer) throw new NotFoundError('Transfer');
  return transfer;
}

export type { Tx };
