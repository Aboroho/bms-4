import 'server-only';

import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';

import { getOrderWarnings, getInventoryWarnings } from '@/lib/warnings';
import { needsCourierSetup } from '@/integrations/courier';
import { requireApiPermission } from '@/lib/api/http';
import { canViewCosts, pageParams, redactAuditRow, scopedStoreContext, text } from './api-query-shared';
import { type SessionUser } from '@/lib/auth/session';
export async function overviewQuery(url: URL, user: SessionUser) {
  requireApiPermission(user, 'orders.view');
  const context = await scopedStoreContext(user, url);
  const storeIds = context.isAllStores ? null : [context.activeStoreId];
  const scope = storeIds ? { storeId: { in: storeIds } } : {};
  const [newOrders, toDispatch, awaitingSettlement, products, recentOrders, orderWarnings, inventoryWarnings, courierUnconfigured] = await Promise.all([
    prisma.order.count({ where: { ...scope, status: { in: ['PENDING', 'ON_HOLD', 'PRE_ORDER', 'CONFIRMED', 'READY_TO_DISPATCH', 'PACKAGED'] } } }),
    prisma.order.count({ where: { ...scope, status: { in: ['CONFIRMED', 'READY_TO_DISPATCH', 'PACKAGED'] } } }),
    prisma.order.count({ where: { ...scope, courierStatus: { in: ['BOOKED', 'IN_TRANSIT', 'DELIVERED'] }, settlementStatus: { notIn: ['SETTLED', 'NOT_APPLICABLE'] } } }),
    // Inactive products never appear on dashboards — only on the Product List.
    prisma.product.count({ where: { status: 'ACTIVE' } }),
    prisma.order.findMany({
      where: scope,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 8,
      select: {
        id: true,
        code: true,
        customerName: true,
        collectable: { select: { amount: true } },
        status: true,
        courierStatus: true,
        settlementStatus: true,
        createdAt: true,
        store: { select: { name: true } },
      },
    }),
    getOrderWarnings(storeIds),
    getInventoryWarnings(storeIds),
    needsCourierSetup(),
  ]);
  return {
    store: {
      activeStoreId: context.activeStoreId,
      isAllStores: context.isAllStores,
      name: context.isAllStores ? 'All stores' : context.stores.find((store) => store.id === context.activeStoreId)?.name ?? 'Your store',
    },
    counts: { activeOrders: newOrders, readyToDispatch: toDispatch, awaitingSettlement, activeProducts: products },
    recentOrders,
    warnings: [...orderWarnings, ...inventoryWarnings],
    courierUnconfigured,
  };
}

export async function activityQuery(url: URL, user: SessionUser) {
  requireApiPermission(user, 'activity.view');
  const paging = pageParams(url, 50);
  const conditions: Prisma.ActivityLogWhereInput[] = [];
  const activityModule = text(url, 'module');
  if (activityModule) conditions.push({ module: activityModule });
  if (url.searchParams.get('overrides') === '1') conditions.push({ OR: [{ action: { contains: 'OVERRIDE', mode: 'insensitive' } }, { reason: { not: null } }] });
  const q = text(url, 'q');
  if (q) conditions.push({ OR: [{ actorName: { contains: q, mode: 'insensitive' } }, { entityRef: { contains: q, mode: 'insensitive' } }, { action: { contains: q, mode: 'insensitive' } }, { entityId: { contains: q, mode: 'insensitive' } }] });
  const where: Prisma.ActivityLogWhereInput = conditions.length ? { AND: conditions } : {};
  const [rows, total] = await Promise.all([
    prisma.activityLog.findMany({
      where,
      skip: (paging.page - 1) * paging.pageSize,
      take: paging.pageSize,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: {
        id: true,
        actorName: true,
        isSystem: true,
        module: true,
        action: true,
        entityType: true,
        entityId: true,
        entityRef: true,
        reason: true,
        beforeData: true,
        afterData: true,
        createdAt: true,
      },
    }),
    prisma.activityLog.count({ where }),
  ]);
  return {
    rows: canViewCosts(user) ? rows : rows.map((row) => redactAuditRow(row)),
    total,
    ...paging,
  };
}
