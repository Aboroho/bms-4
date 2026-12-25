import 'server-only';
import { Prisma } from '@prisma/client';
import type { OrderLineStatus, OrderStatus } from '@prisma/client';
import { prisma } from '@/lib/db';
import { ValidationError } from '@/lib/errors';
import { endOfBusinessDay, parseBusinessDate } from '@/lib/dates';
import { isCalendarDate } from '@/features/orders/domain/hold-until';
import { getAvailabilityForStores } from '@/features/inventory/server';

export type OrderListRow = Prisma.OrderGetPayload<{ select: typeof ORDER_LIST_SELECT }> & {
  preOrderAvailability: 'AVAILABLE' | 'UNAVAILABLE' | null;
};

/**
 * The display row both card surfaces render: the dashboard order list and
 * global search. Deliberately smaller than `ORDER_LIST_SELECT` (which stays
 * the full projection for the v1 orders API): it drops the relations no
 * card reads — status history, delivery log entries and refund ids — plus
 * label/collection/link/line sub-fields nothing in the card path uses.
 * See `ORDER_LIST_CARD_SELECT` below for the field-by-field audit.
 */
export type OrderListCardRow = Prisma.OrderGetPayload<{ select: typeof ORDER_LIST_CARD_SELECT }> & {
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

/** Filter conditions shared by the list rows and the status chips. */
export type OrderListScope = { conditions: Prisma.OrderWhereInput[] };

/**
 * Resolves the non-status filters once so a page render does not run the
 * expensive helper queries (pre-order availability, exchange predicates) twice
 * — once for the rows and once for the status counts.
 */
export async function prepareOrderListScope(params: OrderListFilters): Promise<OrderListScope> {
  return { conditions: await orderListConditions(params, false) };
}

/** The fields enrichment and exact-match ranking read, whichever projection fetched the row. */
type OrderListEnrichmentRow = {
  status: OrderStatus;
  code: string;
  customerPhone: string | null;
  customerAltPhone: string | null;
  consignment: { trackingCode: string | null } | null;
  store: { id: string };
  lines: Array<{ stockItemId: string; quantity: number; status: OrderLineStatus }>;
};

async function listOrdersWithSelect<S extends Prisma.OrderSelect>(
  select: S,
  params: OrderListFilters & { page: number; pageSize: number; scope?: OrderListScope },
): Promise<{ rows: Array<Prisma.OrderGetPayload<{ select: S }> & { preOrderAvailability: 'AVAILABLE' | 'UNAVAILABLE' | null }>; total: number }> {
  const conditions = [...(params.scope?.conditions ?? await orderListConditions(params, false))];
  if (params.statuses && params.statuses.length > 0) conditions.push({ status: { in: params.statuses } });
  else if (params.status && params.status !== 'ALL') conditions.push({ status: params.status });
  const where: Prisma.OrderWhereInput = conditions.length > 0 ? { AND: conditions } : {};
  const [rows, total] = await Promise.all([
    prisma.order.findMany({
      where,
      skip: (params.page - 1) * params.pageSize,
      take: params.pageSize,
      // Stable tie-breaker: createdAt alone repeats across pages when orders are
      // created in the same millisecond.
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select,
    }),
    prisma.order.count({ where }),
  ]);
  // Both projections carry the enrichment fields; read them through the
  // minimal structural view so one core serves the full and card selects.
  const enrichable = rows as unknown as OrderListEnrichmentRow[];
  const preOrders = enrichable.filter((row) => row.status === 'PRE_ORDER');
  // One batched availability read for every store on the page, rather than one
  // query per store represented by a pre-order row.
  const preOrderStoreIds = [...new Set(preOrders.map((row) => row.store.id))];
  const preOrderStockIds = [...new Set(preOrders.flatMap((row) => row.lines.map((line) => line.stockItemId)))];
  const preOrderAvailability = preOrderStoreIds.length > 0
    ? await getAvailabilityForStores(preOrderStoreIds, preOrderStockIds)
    : null;
  const enrichedRows: Array<Prisma.OrderGetPayload<{ select: S }> & { preOrderAvailability: 'AVAILABLE' | 'UNAVAILABLE' | null }> = rows.map((row, index) => {
    const source = enrichable[index]!;
    if (source.status !== 'PRE_ORDER') return { ...row, preOrderAvailability: null };
    const covered = source.lines
      .filter((line) => line.status !== 'CANCELLED')
      .every((line) => {
        const own = line.status === 'PENDING' || line.status === 'CONFIRMED' ? line.quantity : 0;
        return (preOrderAvailability?.get(source.store.id, line.stockItemId).available ?? 0) + own >= line.quantity;
      });
    return { ...row, preOrderAvailability: covered ? 'AVAILABLE' : 'UNAVAILABLE' };
  });
  if (!params.q) return { rows: enrichedRows, total };
  const ranked = enrichedRows
    .map((row, index) => ({ row, index, rank: exactMatchRank(enrichable[index]!, params.q!) }))
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .map((entry) => entry.row);
  return { rows: ranked, total };
}

/**
 * Full-projection order list. The v1 orders API returns these rows verbatim,
 * so this projection is the API contract; the dashboard page and global
 * search use the leaner `listOrdersForCards` instead.
 */
export async function listOrders(params: OrderListFilters & { page: number; pageSize: number; scope?: OrderListScope }) {
  return listOrdersWithSelect(ORDER_LIST_SELECT, params);
}

/**
 * Card-projection order list for the dashboard orders page. Same filters,
 * ordering, pagination, pre-order enrichment and exact-match ranking as
 * `listOrders`; only the fetched fields differ (see ORDER_LIST_CARD_SELECT).
 */
export async function listOrdersForCards(params: OrderListFilters & { page: number; pageSize: number; scope?: OrderListScope }) {
  return listOrdersWithSelect(ORDER_LIST_CARD_SELECT, params);
}

export async function orderStatusCountsFor(params: OrderListFilters, scope?: OrderListScope): Promise<Record<string, number>> {
  const where: Prisma.OrderWhereInput = { AND: scope?.conditions ?? await orderListConditions(params, false) };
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
  confirmedAt: true,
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

/**
 * Card projection shared by the dashboard orders page (`listOrdersForCards`)
 * and global order search. Field audit against every reader of a list row:
 *
 * Kept because a named reader needs it — card-data view model (labels,
 * createdByName, holdUntil, orderDate, collections sum), order card +
 * expanded row (line prices/images, consignment references, location),
 * row targets/warnings (consignment cancellation, courier/attention flags,
 * exchange-link statuses), search card (settlement, address, alt phone),
 * and the server-side enrichment/ranking above (store id, line stock ids,
 * phones, tracking code).
 *
 * Dropped versus `ORDER_LIST_SELECT` because no list/search reader uses
 * them: `statusHistory` and `deliveries` (history belongs to the order
 * detail page), `refunds` (ids only), `labels.createdByName/createdAt`,
 * `collections.source`, `exchangeLinks.id/quantity/exchangeOrderId`,
 * `exchangeLinksAsNew.id/quantity` (only the link status is read), and
 * `lines.returnedQuantity/exchangedQuantity`. Prisma runs one query per
 * selected relation, so dropping the three history-grade relations also
 * removes three round trips from every list render.
 *
 * Print and bulk workflows never read list rows (print flows run their own
 * POS queries; bulk operates on id/code/status maps), and delivery address
 * is carried only for the search card's detail disclosure.
 */
export const ORDER_LIST_CARD_SELECT = {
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
  collections: { select: { amount: true } },
  createdByName: true,
  orderDate: true,
  holdUntil: true,
  createdAt: true,
  labels: {
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    select: { id: true, text: true, type: true, source: true },
  },
  dispatchedAt: true,
  confirmedAt: true,
  isExchange: true,
  originalOrderId: true,
  attentionNeeded: true,
  courierSyncStatus: true,
  consignment: { select: { consignmentId: true, trackingCode: true, provider: true, submittedAt: true, cancelledAt: true } },
  deliveryAddress: true,
  deliveryDistrict: true,
  deliveryUpazila: true,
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
      stockItem: { select: { imageUrl: true, product: { select: { primaryImage: true } } } },
    },
  },
  exchangeLinks: { where: { status: { not: 'CANCELLED' } }, select: { status: true } },
  exchangeLinksAsNew: { where: { status: { not: 'CANCELLED' } }, select: { status: true } },
} satisfies Prisma.OrderSelect;

/**
 * Pre-order availability classification, evaluated entirely in PostgreSQL.
 *
 * It used to read every PRE_ORDER row with its lines into Node and then fetch
 * the AVAILABLE balances for all of them. The rules are unchanged: a pre-order
 * is available when every non-cancelled line fits in the stored AVAILABLE
 * balance for that order's store, adding back the line's own PENDING/CONFIRMED
 * booking. Only the resulting order ids cross the wire, and only for orders
 * that already carry a line in a pre-order/hold state.
 */
async function preOrderIdsByAvailability(availability: 'AVAILABLE' | 'UNAVAILABLE'): Promise<string[]> {
  const wanted = availability === 'AVAILABLE';
  // One pass over the pre-order lines instead of two correlated EXISTS
  // subqueries per order. `hasLiveLine` keeps the original first condition
  // (the order carries a live pre-order/hold line); `isShort` is true when any
  // non-cancelled line does not fit in the store's AVAILABLE balance once the
  // line's own PENDING/CONFIRMED booking is added back. A pre-order is
  // available exactly when it has a live line and no short line.
  const rows = await prisma.$queryRaw<Array<{ id: string }>>(Prisma.sql`
    WITH live AS (
      SELECT l."orderId" AS id,
             bool_or(l."status" IN (${Prisma.join(['PRE_ORDER', 'PENDING', 'CONFIRMED', 'ON_HOLD'].map((status) => Prisma.sql`${status}::"OrderLineStatus"`))})) AS "hasLiveLine",
             bool_or(
               COALESCE((
                 SELECT b."quantity"
                 FROM "InventoryBalance" b
                 WHERE b."stockItemId" = l."stockItemId"
                   AND b."storeId" = o."storeId"
                   AND b."bucket" = ${'AVAILABLE'}::"InventoryBucket"
               ), 0)
               + CASE WHEN l."status" IN (${Prisma.join(['PENDING', 'CONFIRMED'].map((status) => Prisma.sql`${status}::"OrderLineStatus"`))}) THEN l."quantity" ELSE 0 END
               < l."quantity"
             ) AS "isShort"
      FROM "OrderLine" l
      JOIN "Order" o ON o."id" = l."orderId" AND o."status" = ${'PRE_ORDER'}::"OrderStatus"
      WHERE l."status" <> ${'CANCELLED'}::"OrderLineStatus"
      GROUP BY l."orderId"
    )
    SELECT live."id"
    FROM live
    WHERE live."hasLiveLine" AND ${wanted ? Prisma.sql`live."isShort" IS NOT TRUE` : Prisma.sql`live."isShort" IS TRUE`}
  `);
  return rows.map((row) => row.id);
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
      // Both sides of a PROCESSING exchange, expressed as relations instead of
      // materializing every exchange order id in Node.
      conditions.push({
        OR: [
          { exchangeLinks: { some: { status: 'PROCESSING', exchangeOrderId: { not: null } } } },
          { exchangeLinksAsNew: { some: { status: 'PROCESSING' } } },
        ],
      });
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

function exactMatchRank(row: OrderListEnrichmentRow, rawQuery: string): number {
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
