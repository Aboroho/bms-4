import 'server-only';
import type { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import { NotFoundError } from '@/lib/errors';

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
