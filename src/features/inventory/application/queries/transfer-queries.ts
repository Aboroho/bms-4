import 'server-only';
import type { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import { NotFoundError } from '@/lib/errors';
import { getAvailability } from '@/features/inventory/application/movement.service';

export type TransferRow = Prisma.TransferGetPayload<{ select: typeof TRANSFER_SELECT }>;

export type TransferListRow = Prisma.TransferGetPayload<{ select: typeof TRANSFER_LIST_SELECT }>;

export async function listTransfers(params: {
  storeId?: string | null;
  storeIds?: string[];
  q?: string;
  status?: string | null;
  page: number;
  pageSize: number;
}) {
  const conditions: Prisma.TransferWhereInput[] = [];
  if (params.storeId) conditions.push({ OR: [{ fromStoreId: params.storeId }, { toStoreId: params.storeId }] });
  else if (params.storeIds && params.storeIds.length > 0) {
    conditions.push({ OR: [{ fromStoreId: { in: params.storeIds } }, { toStoreId: { in: params.storeIds } }] });
  }
  if (params.status) conditions.push({ status: params.status as never });
  if (params.q) {
    conditions.push({
      OR: [
        { code: { contains: params.q, mode: 'insensitive' } },
        { note: { contains: params.q, mode: 'insensitive' } },
        { lines: { some: { snapshotSku: { contains: params.q, mode: 'insensitive' } } } },
      ],
    });
  }
  const where: Prisma.TransferWhereInput = conditions.length > 0 ? { AND: conditions } : {};
  const [rows, total] = await Promise.all([
    prisma.transfer.findMany({
      where,
      skip: (params.page - 1) * params.pageSize,
      take: params.pageSize,
      orderBy: { createdAt: 'desc' },
      select: TRANSFER_LIST_SELECT,
    }),
    prisma.transfer.count({ where }),
  ]);
  return { rows, total };
}

export async function getTransferDetail(id: string): Promise<TransferRow> {
  const transfer = await prisma.transfer.findUnique({ where: { id }, select: TRANSFER_SELECT });
  if (!transfer) throw new NotFoundError('Transfer');
  return transfer;
}

export async function transferStoreOptions() {
  return prisma.store.findMany({ where: { isActive: true, deletedAt: null }, orderBy: { name: 'asc' }, select: { id: true, name: true, code: true } });
}

/** Stored Available quantities used by the transfer picker and source validation. */
export async function transferAvailability(storeId: string, stockItemIds: string[]) {
  return getAvailability(storeId, stockItemIds);
}

const TRANSFER_SELECT = {
  id: true,
  code: true,
  status: true,
  transferDate: true,
  note: true,
  version: true,
  createdAt: true,
  postedAt: true,
  postedByName: true,
  reversedAt: true,
  reversedByName: true,
  reversalReason: true,
  createdByName: true,
  fromStoreId: true,
  toStoreId: true,
  fromStore: { select: { id: true, name: true, code: true } },
  toStore: { select: { id: true, name: true, code: true } },
  lines: {
    select: {
      id: true,
      stockItemId: true,
      quantity: true,
      snapshotTitle: true,
      snapshotSku: true,
      snapshotVariantLabel: true,
      stockItem: { select: { productId: true, imageUrl: true, product: { select: { primaryImage: true } } } },
    },
  },
} satisfies Prisma.TransferSelect;

const TRANSFER_LIST_SELECT = {
  id: true,
  code: true,
  status: true,
  transferDate: true,
  createdAt: true,
  note: true,
  reversedAt: true,
  fromStore: { select: { name: true } },
  toStore: { select: { name: true } },
  _count: { select: { lines: true } },
  lines: { select: { quantity: true } },
} satisfies Prisma.TransferSelect;
