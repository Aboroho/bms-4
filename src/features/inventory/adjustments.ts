import 'server-only';

import type { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import { assertPermission } from '@/lib/authz';
import type { SessionUser } from '@/lib/auth/session';
import type { AdjustmentListRow } from '@/features/inventory/adjustment-service';

/**
 * Adjustment reads for the history table.
 *
 * An adjustment header lists its lines; the table flattens them into one row per
 * line because each line is its own correction (a count here, a write-off
 * there). The flattening happens in memory from a single indexed read: pages are
 * at most 100 headers.
 */

export type AdjustmentLineRow = {
  id: string;
  adjustmentId: string;
  code: string;
  status: string;
  createdAt: Date;
  adjustmentDate: Date;
  reason: string;
  reasonKind: string | null;
  notes: string | null;
  createdByName: string | null;
  approvedByName: string | null;
  reversedAt: Date | null;
  reversalReason: string | null;
  variantId: string;
  sku: string;
  title: string;
  variantLabel: string | null;
  fromBucket: string;
  toBucket: string;
  quantity: number;
};

export async function listAdjustments(
  user: SessionUser,
  filters: {
    storeId?: string | null;
    storeIds?: string[];
    status?: string;
    q?: string;
    page?: number;
    pageSize?: number;
  },
): Promise<{ rows: AdjustmentLineRow[]; total: number; page: number; pageSize: number }> {
  assertPermission(user, 'inventory.view');
  const page = Math.max(1, filters.page ?? 1);
  const pageSize = Math.min(100, Math.max(10, filters.pageSize ?? 20));

  const where: Prisma.AdjustmentWhereInput = {};
  if (filters.storeId) where.storeId = filters.storeId;
  else if (filters.storeIds && filters.storeIds.length) where.storeId = { in: filters.storeIds };
  if (filters.status) where.status = filters.status as never;
  if (filters.q) {
    const q = filters.q.trim();
    where.OR = [{ code: { contains: q } }, { reason: { contains: q } }];
  }

  const [headers, total] = await Promise.all([
    prisma.adjustment.findMany({
      where,
      include: {
        lines: {
          include: { variant: { select: { id: true, sku: true, label: true, product: { select: { title: true } } } } },
        },
      },
      orderBy: { createdAt: 'desc' },
      skip: (page - 1) * pageSize,
      take: pageSize,
    }),
    prisma.adjustment.count({ where }),
  ]);

  const rows: AdjustmentLineRow[] = headers.flatMap((header) =>
    header.lines.map((line) => ({
      id: line.id,
      adjustmentId: header.id,
      code: header.code,
      status: header.status,
      createdAt: header.createdAt,
      adjustmentDate: header.adjustmentDate,
      reason: header.reason,
      reasonKind: null,
      notes: header.notes,
      createdByName: header.createdByName,
      approvedByName: header.approvedByName,
      reversedAt: header.reversedAt,
      reversalReason: header.reversalReason,
      variantId: line.variantId,
      sku: line.variant.sku,
      title: line.variant.product.title,
      variantLabel: line.variant.label,
      fromBucket: line.fromBucket,
      toBucket: line.toBucket,
      quantity: line.quantity,
    })),
  );

  return { rows, total, page, pageSize };
}

export type { AdjustmentListRow };
