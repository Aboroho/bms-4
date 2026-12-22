import 'server-only';

import { z } from 'zod';
import { prisma } from '@/lib/db';

import { LINE_STATUS_FILTERS } from '@/features/orders/shared';
import { listOrders, orderStatusCountsFor, getOrderDetail, prepareOrderListScope } from '@/features/orders/server';
import { requireApiPermission } from '@/lib/api/http';
import { NotFoundError } from '@/lib/errors';
import { COURIER_STATUSES, ORDER_CHANNELS, ORDER_FLAGS, SETTLEMENT_STATUSES, canViewCosts, dateText, enumText, orderStatuses, pageParams, redactAuditRow, scopedStoreContext, stripFields, text } from './api-query-shared';
import { requireStoreAccess } from '@/lib/auth/session';
import { type SessionUser } from '@/lib/auth/session';
export async function ordersQuery(url: URL, user: SessionUser) {
  requireApiPermission(user, 'orders.view');
  const context = await scopedStoreContext(user, url);
  const { page, pageSize } = pageParams(url, 25);
  const statuses = orderStatuses(url);
  const isExchange = text(url, 'exchange');
  if (isExchange && isExchange !== 'yes' && isExchange !== 'no') {
    throw new z.ZodError([{ code: 'custom', path: ['exchange'], message: 'Use yes or no.' }]);
  }
  const rawCourierFilter = text(url, 'courier');
  const courierFilter = rawCourierFilter?.toLowerCase() === 'any' ? undefined : rawCourierFilter;
  const rawHoldEnd = text(url, 'holdEnd')?.toLowerCase();
  if (rawHoldEnd && !['1', '0', 'true', 'false'].includes(rawHoldEnd)) {
    throw new z.ZodError([{ code: 'custom', path: ['holdEnd'], message: 'Use true or false for holdEnd.' }]);
  }
  const explicitCourierStatus = enumText(url, 'courierStatus', COURIER_STATUSES, { any: true });
  const courierAliasIsStatus = Boolean(courierFilter && COURIER_STATUSES.includes(courierFilter as (typeof COURIER_STATUSES)[number]));
  const filters = {
    q: text(url, 'q'),
    statuses: statuses.length ? statuses as never[] : undefined,
    lineStatus: enumText(url, 'lineStatus', LINE_STATUS_FILTERS) as never,
    courierStatus: explicitCourierStatus ?? (courierAliasIsStatus ? courierFilter : undefined),
    settlement: enumText(url, 'settlement', SETTLEMENT_STATUSES, { any: true }),
    channel: enumText(url, 'channel', ORDER_CHANNELS, { any: true }),
    customerName: text(url, 'customerName'),
    phone: text(url, 'phone'),
    courierProvider: text(url, 'courierProvider') ?? (courierFilter && !courierAliasIsStatus ? courierFilter : undefined),
    paymentStatus: enumText(url, 'paymentStatus', ['PENDING', 'UNPAID', 'PAID'] as const, { any: true })
      ?? enumText(url, 'payment', ['PENDING', 'UNPAID', 'PAID'] as const, { any: true }),
    product: text(url, 'product'),
    isExchange: isExchange as 'yes' | 'no' | undefined,
    preorderAvailability: enumText(url, 'preorderAvailability', ['AVAILABLE', 'UNAVAILABLE'] as const, { any: true }),
    district: text(url, 'district'),
    from: dateText(url, 'from'),
    to: dateText(url, 'to'),
    holdByDate: dateText(url, 'holdByDate'),
    holdEnd: rawHoldEnd === '1' || rawHoldEnd === 'true',
    flag: enumText(url, 'flag', ORDER_FLAGS),
    storeId: context.isAllStores ? null : context.activeStoreId,
  };
  const id = text(url, 'id');
  if (id) {
    // Authorize against the live relational store assignment, never a cached
    // order-detail projection.
    const access = await prisma.order.findUnique({ where: { id }, select: { storeId: true } });
    if (!access) throw new NotFoundError('Order');
    await requireStoreAccess(access.storeId, user);
    const order = await getOrderDetail(id);
    if (canViewCosts(user)) return order;
    return {
      ...order,
      lines: order.lines.map((line) =>
        stripFields(line as unknown as Record<string, unknown>, ['productCostSnapshot']),
      ),
      activityLogs: order.activityLogs.map((entry) => redactAuditRow(entry)),
    };
  }
  const scope = await prepareOrderListScope(filters);
  const [{ rows, total }, counts] = await Promise.all([
    listOrders({ ...filters, page, pageSize, scope }),
    orderStatusCountsFor(filters, scope),
  ]);
  return { rows, total, page, pageSize, statusCounts: counts };
}
