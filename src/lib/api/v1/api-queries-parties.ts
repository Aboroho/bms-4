import 'server-only';

import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';

import { listCustomers, getCustomer } from '@/features/customers/server';
import { listSuppliers, getSupplier } from '@/features/suppliers/server';
import { requireApiPermission } from '@/lib/api/http';
import { CUSTOMER_STATUSES, canViewCosts, canViewOrderHistory, dateText, enumText, pageParams, scopedStoreContext, stripFields, text } from './api-query-shared';
import { type SessionUser } from '@/lib/auth/session';
export async function customersQuery(url: URL, user: SessionUser) {
  requireApiPermission(user, 'customers.view');
  const id = text(url, 'id');
  if (id) {
    const customer = await getCustomer(id);
    if (!canViewOrderHistory(user)) {
      return { customer: { ...customer, orderCount: null, lastOrderAt: null }, orders: [] };
    }
    const context = await scopedStoreContext(user, url, 'store');
    const orderWhere: Prisma.OrderWhereInput = {
      customerId: id,
      ...(context.isAllStores ? {} : { storeId: context.activeStoreId }),
    };
    const [orders, orderCount, latestOrder] = await Promise.all([
      prisma.order.findMany({
        where: orderWhere,
        orderBy: { createdAt: 'desc' },
        take: 25,
        select: { id: true, code: true, status: true, collectable: { select: { amount: true } }, createdAt: true, store: { select: { name: true } } },
      }),
      prisma.order.count({ where: orderWhere }),
      prisma.order.findFirst({ where: orderWhere, orderBy: { createdAt: 'desc' }, select: { createdAt: true } }),
    ]);
    return {
      customer: { ...customer, orderCount, lastOrderAt: latestOrder?.createdAt ?? null },
      orders,
    };
  }
  const paging = pageParams(url, 25);
  const result = await listCustomers({
    q: text(url, 'q'),
    filterName: text(url, 'name'),
    filterPhone: text(url, 'phone'),
    status: enumText(url, 'status', ['ALL', ...CUSTOMER_STATUSES] as const) as never,
    activity: enumText(url, 'activity', ['ACTIVE_30', 'ACTIVE_90', 'STALE_90', 'NEVER'] as const),
    from: dateText(url, 'from'),
    to: dateText(url, 'to'),
    ...paging,
  });
  return { ...result, ...paging };
}

export async function suppliersQuery(url: URL, user: SessionUser) {
  requireApiPermission(user, 'suppliers.view');
  const id = text(url, 'id');
  if (id) {
    const supplier = await getSupplier(id);
    if (canViewCosts(user)) return supplier;
    return {
      ...supplier,
      purchases: supplier.purchases.map((purchase) =>
        stripFields(purchase as unknown as Record<string, unknown>, ['declaredTotal']),
      ),
    };
  }
  return listSuppliers({ q: text(url, 'q'), status: (enumText(url, 'status', ['ALL', 'ACTIVE', 'ARCHIVED'] as const) ?? 'ALL') as never });
}
