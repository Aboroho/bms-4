import 'server-only';
import { Prisma } from '@prisma/client';
import type { OrderLineStatus, OrderStatus } from '@prisma/client';
import { prisma } from '@/lib/db';
import { ValidationError } from '@/lib/errors';
import { endOfBusinessDay, parseBusinessDate } from '@/lib/dates';
import { isCalendarDate } from '@/features/orders/domain/hold-until';
import { getAvailability } from '@/features/inventory/server';

export type OrderListRow = Prisma.OrderGetPayload<{ select: typeof ORDER_LIST_SELECT }> & {
  preOrderAvailability: 'AVAILABLE' | 'UNAVAILABLE' | null;
};

export type OrderListFilters = {
  q?: string;
  status?: OrderStatus | 'ALL';
  statuses?: OrderStatus[];
  lineStatus?: OrderLineStatus;
  courierStatus?: string;
  settlement?: string;
  storeId?: string | null;
  storeIds?: string[];
  flag?: string;
  channel?: string;
  customerName?: string;
  phone?: string;
  courierProvider?: string;
  paymentStatus?: string;
  product?: string;
  isExchange?: 'yes' | 'no';
  preorderAvailability?: 'AVAILABLE' | 'UNAVAILABLE';
  district?: string;
  from?: string;
  to?: string;
  /** Exact requested Hold until business date. */
  holdByDate?: string;
  /** Hold dates at or before the current Asia/Dhaka business day. */
  holdEnd?: boolean;
};

export async function listOrders(params: OrderListFilters & { page: number; pageSize: number }) {
  const conditions = await orderListConditions(params, true);
  const where: Prisma.OrderWhereInput = conditions.length > 0 ? { AND: conditions } : {};
  const [rows, total] = await Promise.all([
    prisma.order.findMany({
      where,
      skip: (params.page - 1) * params.pageSize,
      take: params.pageSize,
      orderBy: { createdAt: 'desc' },
      select: ORDER_LIST_SELECT,
    }),
    prisma.order.count({ where }),
  ]);
  const preOrders = rows.filter((row) => row.status === 'PRE_ORDER');
  const availabilityByStore = new Map<string, Map<string, { available: number }>>();
  await Promise.all([...new Set(preOrders.map((row) => row.store.id))].map(async (storeId) => {
    const ids = [...new Set(preOrders.filter((row) => row.store.id === storeId).flatMap((row) => row.lines.map((line) => line.stockItemId)))];
    availabilityByStore.set(storeId, await getAvailability(storeId, ids));
  }));
  const enrichedRows: OrderListRow[] = rows.map((row) => {
    if (row.status !== 'PRE_ORDER') return { ...row, preOrderAvailability: null };
    const availability = availabilityByStore.get(row.store.id);
    const covered = row.lines
      .filter((line) => line.status !== 'CANCELLED')
      .every((line) => {
        const own = line.status === 'PENDING' || line.status === 'CONFIRMED' ? line.quantity : 0;
        return (availability?.get(line.stockItemId)?.available ?? 0) + own >= line.quantity;
      });
    return { ...row, preOrderAvailability: covered ? 'AVAILABLE' : 'UNAVAILABLE' };
  });
  if (!params.q) return { rows: enrichedRows, total };
  const ranked = enrichedRows
    .map((row, index) => ({ row, index, rank: exactMatchRank(row, params.q!) }))
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .map((entry) => entry.row);
  return { rows: ranked, total };
}

export async function orderStatusCountsFor(params: OrderListFilters): Promise<Record<string, number>> {
  const where: Prisma.OrderWhereInput = { AND: await orderListConditions(params, false) };
  const groups = await prisma.order.groupBy({ by: ['status'], where, _count: { _all: true } });
  return Object.fromEntries(groups.map((group) => [group.status, group._count._all]));
}

export async function orderStatusCounts(storeId: string | null): Promise<Record<string, number>> {
  const groups = await prisma.order.groupBy({ by: ['status'], where: storeId ? { storeId } : {}, _count: { _all: true } });
  return Object.fromEntries(groups.map((group) => [group.status, group._count._all]));
}

export { ORDER_LIST_SELECT };

export type { OrderListRow as OrderListRecord };

export { rowTotalUnits };

const ORDER_LIST_SELECT = {
  id: true,
  code: true,
  channel: true,
  status: true,
  courierStatus: true,
  settlementStatus: true,
  customerName: true,
  customerPhone: true,
  customerAltPhone: true,
  collectable: { select: { amount: true } },
  collections: { select: { amount: true, source: true } },
  createdByName: true,
  orderDate: true,
  holdUntil: true,
  createdAt: true,
  labels: {
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    select: { id: true, text: true, type: true, source: true, createdByName: true, createdAt: true },
  },
  dispatchedAt: true,
  isExchange: true,
  originalOrderId: true,
  attentionNeeded: true,
  courierSyncStatus: true,
  consignment: { select: { consignmentId: true, trackingCode: true, provider: true, submittedAt: true, cancelledAt: true } },
  deliveryAddress: true,
  deliveryDistrict: true,
  deliveryUpazila: true,
  refunds: { select: { id: true } },
  store: { select: { id: true, name: true } },
  lines: {
    select: {
      id: true,
      stockItemId: true,
      sku: true,
      productTitle: true,
      variantLabel: true,
      quantity: true,
      unitPrice: true,
      lineTotal: true,
      status: true,
      returnedQuantity: true,
      exchangedQuantity: true,
      stockItem: { select: { imageUrl: true, product: { select: { primaryImage: true } } } },
    },
  },
  exchangeLinks: { where: { status: { not: 'CANCELLED' } }, select: { id: true, quantity: true, status: true, exchangeOrderId: true } },
  exchangeLinksAsNew: { where: { status: { not: 'CANCELLED' } }, select: { id: true, quantity: true, status: true } },
  statusHistory: { orderBy: { createdAt: 'desc' }, take: 2, select: { id: true, fromStatus: true, toStatus: true, scope: true, createdAt: true, actorName: true } },
  deliveries: { orderBy: { createdAt: 'desc' }, take: 2, select: { id: true, event: true, detail: true, createdAt: true, actorName: true } },
} satisfies Prisma.OrderSelect;

async function preOrderIdsByAvailability(availability: 'AVAILABLE' | 'UNAVAILABLE'): Promise<string[]> {
  // A pre-order is available as soon as every active line fits inside the
  // stored Available bucket, adding back a booking already held by that line.
  const orders = await prisma.order.findMany({
    where: { status: 'PRE_ORDER', lines: { some: { status: { in: ['PRE_ORDER', 'PENDING', 'CONFIRMED', 'ON_HOLD'] } } } },
    select: { id: true, storeId: true, lines: { where: { status: { not: 'CANCELLED' } }, select: { stockItemId: true, quantity: true, status: true } } },
  });
  if (orders.length === 0) return [];
  const storeIds = [...new Set(orders.map((order) => order.storeId))];
  const stockIds = [...new Set(orders.flatMap((order) => order.lines.map((line) => line.stockItemId)))];
  const balances = await prisma.inventoryBalance.findMany({
    where: { stockItemId: { in: stockIds }, storeId: { in: storeIds }, bucket: 'AVAILABLE' },
    select: { stockItemId: true, storeId: true, quantity: true },
  });
  const byKey = new Map(balances.map((balance) => [`${balance.stockItemId}:${balance.storeId}`, balance.quantity]));
  const wanted = availability === 'AVAILABLE';
  return orders
    .filter((order) => {
      const covered = order.lines
        .filter((line) => line.status !== 'CANCELLED')
        .every((line) => {
          const available = byKey.get(`${line.stockItemId}:${order.storeId}`) ?? 0;
          const ownBooking = line.status === 'PENDING' || line.status === 'CONFIRMED' ? line.quantity : 0;
          return available + ownBooking >= line.quantity;
        });
      return covered === wanted;
    })
    .map((order) => order.id);
}

async function outstandingExchangeOrderIds(): Promise<string[]> {
  const links = await prisma.exchangeLink.findMany({
    where: { status: 'PROCESSING', exchangeOrderId: { not: null } },
    select: { originalOrderId: true, exchangeOrderId: true },
  });
  const ids = new Set<string>();
  for (const link of links) {
    ids.add(link.originalOrderId);
    if (link.exchangeOrderId) ids.add(link.exchangeOrderId);
  }
  return [...ids];
}

async function orderListConditions(params: OrderListFilters, includeStatus: boolean): Promise<Prisma.OrderWhereInput[]> {
  const conditions: Prisma.OrderWhereInput[] = [];
  if (params.storeId) conditions.push({ storeId: params.storeId });
  else if (params.storeIds && params.storeIds.length > 0) conditions.push({ storeId: { in: params.storeIds } });
  if (includeStatus) {
    if (params.statuses && params.statuses.length > 0) conditions.push({ status: { in: params.statuses } });
    else if (params.status && params.status !== 'ALL') conditions.push({ status: params.status });
  }
  if (params.lineStatus) conditions.push({ lines: { some: { status: params.lineStatus } } });
  if (params.courierStatus) conditions.push({ courierStatus: params.courierStatus as never });
  if (params.settlement) conditions.push({ settlementStatus: params.settlement as never });
  if (params.channel) conditions.push({ channel: params.channel as never });
  if (params.customerName) conditions.push({ customerName: { contains: params.customerName, mode: 'insensitive' } });
  if (params.district) conditions.push({ deliveryDistrict: { contains: params.district, mode: 'insensitive' } });
  if (params.isExchange === 'yes') conditions.push({ isExchange: true });
  if (params.isExchange === 'no') conditions.push({ isExchange: false });
  if (params.courierProvider) conditions.push({ consignment: { provider: params.courierProvider } });
  if (params.paymentStatus === 'PENDING') conditions.push({ settlementStatus: { in: ['UNSETTLED', 'IN_PAYMENT'] } });
  if (params.paymentStatus === 'UNPAID') conditions.push({ settlementStatus: 'UNSETTLED' });
  if (params.paymentStatus === 'PAID') conditions.push({ settlementStatus: 'SETTLED' });
  if (params.product) {
    conditions.push({
      lines: {
        some: {
          OR: [{ productTitle: { contains: params.product, mode: 'insensitive' } }, { sku: { contains: params.product, mode: 'insensitive' } }, { variantLabel: { contains: params.product, mode: 'insensitive' } }],
        },
      },
    });
  }
  if (params.from) conditions.push({ orderDate: { gte: new Date(`${params.from}T00:00:00.000Z`) } });
  if (params.to) conditions.push({ orderDate: { lte: new Date(`${params.to}T23:59:59.999Z`) } });
  if (params.holdByDate || params.holdEnd) {
    const holdConditions: Prisma.OrderWhereInput[] = [
      { status: { in: ['ON_HOLD', 'PRE_ORDER'] } },
      { holdUntil: { not: null } },
    ];
    if (params.holdByDate) {
      if (!isCalendarDate(params.holdByDate)) throw new ValidationError('Use a valid YYYY-MM-DD date for Hold by date.');
      const start = parseBusinessDate(params.holdByDate);
      holdConditions.push({ holdUntil: { gte: start, lte: endOfBusinessDay(start) } });
    }
    if (params.holdEnd) holdConditions.push({ holdUntil: { lte: endOfBusinessDay(new Date()) } });
    conditions.push(...holdConditions);
  }
  if (params.preorderAvailability) conditions.push({ id: { in: await preOrderIdsByAvailability(params.preorderAvailability) } });
  if (params.q) {
    const digits = params.q.replace(/[^\d]/g, '');
    conditions.push({
      OR: [
        { code: { contains: params.q, mode: 'insensitive' } },
        { customerName: { contains: params.q, mode: 'insensitive' } },
        { customerPhone: { contains: params.q, mode: 'insensitive' } },
        { customerAltPhone: { contains: params.q, mode: 'insensitive' } },
        { consignment: { trackingCode: { contains: params.q, mode: 'insensitive' } } },
        ...(digits.length >= 3
          ? [{ customerPhone: { contains: digits, mode: 'insensitive' as const } }, { customerAltPhone: { contains: digits, mode: 'insensitive' as const } }, { consignment: { trackingCode: { contains: digits, mode: 'insensitive' as const } } }]
          : []),
      ],
    });
  }
  switch (params.flag) {
    case 'courier_sync':
      conditions.push({ courierSyncStatus: 'REQUIRED' });
      break;
    case 'courier_conflict':
      conditions.push({ courierStatus: 'UNKNOWN' });
      break;
    case 'exchange_not_received':
      conditions.push({ id: { in: await outstandingExchangeOrderIds() } });
      break;
    case 'return_pending':
      conditions.push({ lines: { some: { status: { in: ['RETURN_PROCESSING', 'EXCHANGE_PROCESSING'] } } } });
      break;
    case 'delivery_attention':
      conditions.push({ attentionNeeded: true });
      break;
    default:
      break;
  }
  return conditions;
}

function exactMatchRank(row: OrderListRow, rawQuery: string): number {
  const query = rawQuery.trim();
  if (!query) return 99;
  const digits = query.replace(/[^\d]/g, '').replace(/^880/, '').replace(/^0?/, '0');
  const phoneMatch = (candidate: string | null) => {
    if (!candidate) return false;
    const value = candidate.replace(/[^\d]/g, '').replace(/^880/, '').replace(/^0?/, '0');
    return candidate === query || (digits.length >= 6 && value === digits);
  };
  if (row.code.toLowerCase() === query.toLowerCase()) return 0;
  if (phoneMatch(row.customerPhone) || phoneMatch(row.customerAltPhone)) return 1;
  if (row.consignment?.trackingCode && row.consignment.trackingCode.toLowerCase() === query.toLowerCase()) return 2;
  if (row.code.toLowerCase().includes(query.toLowerCase())) return 3;
  return 4;
}

function rowTotalUnits(row: OrderListRow): number {
  return row.lines.reduce((total, line) => total + line.quantity, 0);
}

/** Recent order summaries for the customer detail page. */
export async function getCustomerOrderSummaries(customerId: string, take = 25) {
  return prisma.order.findMany({
    where: { customerId },
    orderBy: { createdAt: 'desc' },
    take,
    select: { id: true, code: true, status: true, collectable: { select: { amount: true } }, createdAt: true, store: { select: { name: true } } },
  });
}
