import 'server-only';

import { z } from 'zod';
import { prisma } from '@/lib/db';

import { getInventoryOverview } from '@/features/inventory/server';
import { getAdjustment, listAdjustments } from '@/features/inventory/server';
import { recentMovements } from '@/features/inventory/server';
import { getTransferDetail, listTransfers, transferAvailability } from '@/features/inventory/server';
import { requireApiPermission } from '@/lib/api/http';
import { ForbiddenError } from '@/lib/errors';
import { TRANSFER_STATUSES, canViewCosts, enumText, listParam, pageParams, requiredText, scopedStoreContext, text } from './api-query-shared';
import { can } from '@/lib/auth/authorize';
import { assignedStoreIds } from '@/lib/auth/session';
import { requireActiveStore, requireStoreAccess } from '@/lib/auth/session';
import { type SessionUser } from '@/lib/auth/session';
export async function inventoryQuery(url: URL, user: SessionUser) {
  requireApiPermission(user, 'inventory.view');
  const context = await scopedStoreContext(user, url, 'store');
  const paging = pageParams(url, 30);
  const storeId = context.isAllStores ? null : context.activeStoreId;
  const result = await getInventoryOverview({
    storeId,
    stores: context.stores.map(({ id, name }) => ({ id, name })),
    storeTotalLabel: user.isSuperAdmin ? 'Business-wide total' : 'Visible-store total',
    q: text(url, 'q'),
    categoryId: text(url, 'categoryId'),
    brandId: text(url, 'brandId'),
    stockStatus: enumText(url, 'stockStatus', ['ALL', 'NORMAL', 'LOW', 'OUT', 'NEGATIVE'] as const, { any: true }),
    ...paging,
    includeValue: canViewCosts(user),
  });
  return { ...result, page: paging.page, pageSize: paging.pageSize, activeStoreId: storeId ?? 'all' };
}

export async function inventoryAdjustmentsQuery(url: URL, user: SessionUser) {
  requireApiPermission(user, 'inventory.view');
  const id = text(url, 'id');
  if (id) {
    const detail = await getAdjustment(id);
    await requireStoreAccess(detail.storeId, user);
    return detail;
  }
  const context = await scopedStoreContext(user, url, 'store');
  const paging = pageParams(url, 25);
  return {
    ...(await listAdjustments({
      storeId: context.isAllStores ? null : context.activeStoreId,
      q: text(url, 'q'),
      status: enumText(url, 'status', ['DRAFT', 'POSTED', 'REVERSED'] as const),
      ...paging,
    })),
    ...paging,
  };
}

export async function inventoryMovementsQuery(url: URL, user: SessionUser) {
  requireApiPermission(user, 'inventory.movements.view');
  const storeId = requiredText(url, 'storeId');
  const stockItemId = requiredText(url, 'stockItemId');
  await requireActiveStore(storeId, user);
  const take = z.coerce.number().int().min(1).max(100).default(10).parse(url.searchParams.get('take') ?? undefined);
  return recentMovements(stockItemId, take, storeId);
}

/** Transfer counts per status across the stores the caller can see. */
export async function transferStatusCounts(storeIds: string[]): Promise<Record<string, number>> {
  const groups = await prisma.transfer.groupBy({
    by: ['status'],
    where: { OR: [{ fromStoreId: { in: storeIds } }, { toStoreId: { in: storeIds } }] },
    _count: { _all: true },
  });
  return Object.fromEntries(groups.map((group) => [group.status, group._count._all]));
}

export async function transfersQuery(url: URL, user: SessionUser) {
  requireApiPermission(user, 'transfers.view');
  const id = text(url, 'id');
  if (id) {
    const transfer = await getTransferDetail(id);
    if (!user.isSuperAdmin && !assignedStoreIds(user).includes(transfer.fromStoreId) && !assignedStoreIds(user).includes(transfer.toStoreId)) {
      throw new ForbiddenError('You do not have access to this transfer.');
    }
    return transfer;
  }
  const context = await scopedStoreContext(user, url);
  const storeIds = context.isAllStores ? context.stores.map((store) => store.id) : [context.activeStoreId];
  const paging = pageParams(url, 20);
  const status = enumText(url, 'status', ['ALL', ...TRANSFER_STATUSES] as const);
  const [list, statusCounts] = await Promise.all([
    listTransfers({ storeIds, q: text(url, 'q'), status: status === 'ALL' ? undefined : status, ...paging }),
    transferStatusCounts(storeIds),
  ]);
  return { ...list, ...paging, statusCounts };
}

export async function transferAvailabilityQuery(url: URL, user: SessionUser) {
  requireApiPermission(user, 'transfers.create');
  const storeId = requiredText(url, 'storeId');
  await requireActiveStore(storeId, user);
  const stockItemIds = listParam(url, 'stockItemId');
  if (stockItemIds.length > 200) throw new z.ZodError([{ code: 'custom', path: ['stockItemId'], message: 'At most 200 stockItemId values are allowed.' }]);
  return transferAvailability(storeId, stockItemIds);
}
