import 'server-only';

import { prisma } from '@/lib/db';
import { assertPermission } from '@/lib/authz';
import type { SessionUser } from '@/lib/auth/session';
import { NotFoundError } from '@/lib/errors';
import type { TransferListRow } from '@/features/inventory/transfer-service';

/**
 * Transfer reads.
 *
 * A transfer is an immediate document: creating it moves stock out of the origin
 * and into the destination in the same transaction, and the only later state is
 * a reversal. So the list is a history of movements, never a queue of pending
 * receipts — the old draft/send/receive walkthrough was a different model and is
 * gone with it.
 */

export type TransferRow = Omit<TransferListRow, 'lines' | '_count'> & {
  lineCount: number;
  unitCount: number;
  lines: Array<{
    id: string;
    variantId: string;
    quantity: number;
    snapshotSku: string;
    snapshotTitle: string;
    snapshotVariantLabel: string | null;
  }>;
};

export async function listTransfers(
  user: SessionUser,
  filters: { storeIds?: string[]; status?: string; q?: string; page?: number; pageSize?: number },
): Promise<{ rows: TransferRow[]; total: number; page: number; pageSize: number }> {
  assertPermission(user, 'inventory.view');
  const page = Math.max(1, filters.page ?? 1);
  const pageSize = Math.min(100, Math.max(10, filters.pageSize ?? 20));
  const where: NonNullable<Parameters<typeof prisma.transfer.findMany>[0]>['where'] = {};
  if (filters.storeIds && filters.storeIds.length) {
    where.OR = [{ fromStoreId: { in: filters.storeIds } }, { toStoreId: { in: filters.storeIds } }];
  }
  if (filters.status) where.status = filters.status as never;
  if (filters.q) {
    const q = filters.q.trim();
    const stockSearch = {
      OR: [{ code: { contains: q } }, { note: { contains: q } }, { fromStore: { name: { contains: q } } }, { toStore: { name: { contains: q } } }],
    };
    where.AND = [stockSearch];
  }
  const [records, total] = await Promise.all([
    prisma.transfer.findMany({
      where,
      include: {
        fromStore: { select: { id: true, name: true } },
        toStore: { select: { id: true, name: true } },
        lines: { select: { id: true, variantId: true, quantity: true, snapshotSku: true, snapshotTitle: true, snapshotVariantLabel: true } },
      },
      orderBy: { createdAt: 'desc' },
      skip: (page - 1) * pageSize,
      take: pageSize,
    }),
    prisma.transfer.count({ where }),
  ]);
  const rows: TransferRow[] = records.map(({ lines, ...transfer }) => ({
    ...transfer,
    lineCount: lines.length,
    unitCount: lines.reduce((sum, line) => sum + line.quantity, 0),
    lines,
  }));
  return { rows, total, page, pageSize };
}

/** Counts per status for the filter chips, scoped to the caller's stores. */
export async function transferStatusCounts(storeIds: string[]): Promise<Record<string, number>> {
  const scope = storeIds.length ? { OR: [{ fromStoreId: { in: storeIds } }, { toStoreId: { in: storeIds } }] } : {};
  const grouped = await prisma.transfer.groupBy({ by: ['status'], _count: { _all: true }, where: scope });
  return Object.fromEntries(grouped.map((row) => [row.status, row._count._all]));
}

export async function getTransferDetail(user: SessionUser, transferId: string) {
  assertPermission(user, 'inventory.view');
  const transfer = await prisma.transfer.findUnique({
    where: { id: transferId },
    include: {
      fromStore: { select: { id: true, name: true } },
      toStore: { select: { id: true, name: true } },
      lines: {
        include: { variant: { select: { id: true, sku: true, label: true, product: { select: { title: true } } } } },
        orderBy: { snapshotSku: 'asc' },
      },
    },
  });
  if (!transfer) throw new NotFoundError('Transfer');
  return transfer;
}

/**
 * Origin availability for each line, so the detail page can show what was left
 * behind. Only meaningful while the document is posted; a reversed transfer
 * already has its stock back.
 */
export async function transferAvailability(
  transferId: string,
  storeId: string,
): Promise<Array<{ variantId: string; available: number }>> {
  const lines = await prisma.transferLine.findMany({ where: { transferId }, select: { variantId: true } });
  const variantIds = lines.map((line) => line.variantId);
  if (variantIds.length === 0) return [];
  const balances = await prisma.storeBalance.findMany({
    where: { variantId: { in: variantIds }, storeId, bucket: { in: ['ON_HAND', 'BOOKED'] } },
    select: { variantId: true, bucket: true, quantity: true },
  });
  return variantIds.map((variantId) => {
    const onHand = balances.find((row) => row.variantId === variantId && row.bucket === 'ON_HAND')?.quantity ?? 0;
    const reserved = balances.find((row) => row.variantId === variantId && row.bucket === 'BOOKED')?.quantity ?? 0;
    return { variantId, available: onHand - reserved };
  });
}
