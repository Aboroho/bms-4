import 'server-only';
import { Prisma } from '@prisma/client';
import type { OrderLineStatus, OrderStatus } from '@prisma/client';
import { prisma } from '@/lib/db';
import { ValidationError } from '@/lib/errors';
import { endOfBusinessDay, parseBusinessDate } from '@/lib/dates';
import { isCalendarDate } from '@/features/orders/domain/hold-until';
import { getAvailabilityForStores } from '@/features/inventory/server';
import { normalizePhone } from '@/lib/validation/phone';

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
 * Resolves the non-status, non-search filters once so a page render does not
 * run the expensive helper queries (pre-order availability, exchange
 * predicates) twice — once for the rows and once for the status counts.
 * The free-text search (`q`) is deliberately NOT baked in: row listing needs
 * it as ranked exact-match groups (see `rankedSearchPage`), while the status
 * counts apply it as a plain predicate. Both derive it from the same
 * `searchConditionFor`, so they can never disagree about what matches.
 */
export async function prepareOrderListScope(params: OrderListFilters): Promise<OrderListScope> {
  return { conditions: await orderListConditions(params, false) };
}

/** The fields enrichment and exact-match ranking read, whichever projection fetched the row. */
type OrderListEnrichmentRow = {
  status: OrderStatus;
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
  const query = params.q?.trim() ?? '';
  const skip = (params.page - 1) * params.pageSize;

  let rows: Array<Prisma.OrderGetPayload<{ select: S }>>;
  let total: number;
  if (query) {
    // Ranked search: exact identifiers first, partial name last — resolved
    // against the full filtered set BEFORE pagination (see rankedSearchPage),
    // then only the page's orders are fetched with the caller's projection.
    const ranked = await rankedSearchPage(where, query, params.page, params.pageSize);
    total = ranked.total;
    const fetched = ranked.pageIds.length > 0
      ? await prisma.order.findMany({ where: { AND: [where, { id: { in: ranked.pageIds } }] }, select })
      : [];
    const byId = new Map(fetched.map((row) => [(row as unknown as { id: string }).id, row]));
    rows = ranked.pageIds.flatMap((id) => {
      const row = byId.get(id);
      return row ? [row] : [];
    });
  } else if (hasOnlySimplePreOrderFilters(params)) {
    // Single-query path: the CTE, scope, ordering, page and total all resolve
    // in PostgreSQL; only this page's ids return for the caller's projection.
    const page = await preOrderPageRaw(params);
    total = page.total;
    const fetched = page.pageIds.length > 0
      ? await prisma.order.findMany({ where: { id: { in: page.pageIds } }, select })
      : [];
    const byId = new Map(fetched.map((row) => [(row as unknown as { id: string }).id, row]));
    rows = page.pageIds.flatMap((id) => {
      const row = byId.get(id);
      return row ? [row] : [];
    });
  } else {
    [rows, total] = await Promise.all([
      prisma.order.findMany({
        where,
        skip,
        take: params.pageSize,
        // Stable tie-breaker: createdAt alone repeats across pages when orders are
        // created in the same millisecond.
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        select,
      }),
      prisma.order.count({ where }),
    ]);
  }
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
  return { rows: enrichedRows, total };
}

/**
 * Order-search semantics (§5 of the order search/bulk/pricing task).
 *
 * A search matches an order when the (trimmed) query is exactly its order
 * code, its canonical order id, the complete normalized customer phone or
 * alternative phone, or its courier consignment id — or, only when the query
 * consists exclusively of Unicode letters, combining marks and whitespace
 * (Bangla and Latin names alike; any digit or symbol disqualifies it), a
 * partial customer-name
 * match. Tracking codes are deliberately not searchable. Phones are stored
 * in canonical 01XXXXXXXXX form (normalized at write time), so a complete
 * number typed as 01…, +880… or 880… all resolve to the same stored value;
 * the raw query is also tried verbatim so any legacy unrecognized stored
 * value still matches when typed identically. Display values are never
 * rewritten by search.
 */
type OrderSearchTerms = { phoneValues: string[]; namePartial: string | null };

function buildOrderSearch(query: string): OrderSearchTerms {
  const normalized = normalizePhone(query);
  const phoneValues = normalized && /^01[3-9]\d{8}$/.test(normalized)
    ? [...new Set([normalized, query])]
    : [];
  // Letters, combining marks and whitespace: Indic scripts write vowel signs
  // as combining marks (e.g. Bengali ি U+09BF is category Mc), so a
  // letters-only class would wrongly reject ordinary Bangla names.
  const namePartial = /^[\p{L}\p{M}\s]+$/u.test(query) ? query : null;
  return { phoneValues, namePartial };
}

/** The plain match predicate (all ranks OR-ed) — used by the status counts. */
function searchConditionFor(query: string): Prisma.OrderWhereInput {
  const search = buildOrderSearch(query);
  const terms: Prisma.OrderWhereInput[] = [
    { code: { equals: query, mode: 'insensitive' } },
    { id: query },
    { consignment: { consignmentId: { equals: query, mode: 'insensitive' } } },
  ];
  for (const value of search.phoneValues) {
    terms.push({ customerPhone: value }, { customerAltPhone: value });
  }
  if (search.namePartial) {
    terms.push({ customerName: { contains: search.namePartial, mode: 'insensitive' } });
  }
  return { OR: terms };
}

/**
 * Resolves one ranked search page against the full filtered set.
 *
 * Rank order: (0) exact order code / canonical id, (1) exact phone or
 * alternative phone, (2) exact consignment id, (3) partial name. Every rank
 * is matched in the database inside the caller's ordinary conditions (store,
 * status, dates, flags… all still constrain search) and an order belongs to
 * its highest rank only. Ranks 0–2 are identifier-equal and therefore
 * bounded (a unique code/id, one customer's orders for a phone, one
 * consignment), so their ids are fully resolved; the name rank can match
 * many orders and is counted and paginated in the database. The page slice
 * is then cut across the ranked sequence, so an exact match on page 9 of
 * the parts is never hidden behind newer partial matches.
 */
async function rankedSearchPage(
  where: Prisma.OrderWhereInput,
  query: string,
  page: number,
  pageSize: number,
): Promise<{ total: number; pageIds: string[] }> {
  const search = buildOrderSearch(query);
  const orderBy: Prisma.OrderOrderByWithRelationInput[] = [{ createdAt: 'desc' }, { id: 'desc' }];
  const fetchIds = (extra: Prisma.OrderWhereInput) =>
    prisma.order.findMany({ where: { AND: [where, extra] }, select: { id: true }, orderBy });

  const seen = new Set<string>();
  const exactGroups: string[][] = [];
  const takeGroup = async (extra: Prisma.OrderWhereInput) => {
    const group = (await fetchIds(extra)).map((row) => row.id).filter((id) => !seen.has(id));
    for (const id of group) seen.add(id);
    exactGroups.push(group);
  };

  await takeGroup({ OR: [{ code: { equals: query, mode: 'insensitive' } }, { id: query }] });
  if (search.phoneValues.length > 0) {
    await takeGroup({
      OR: search.phoneValues.flatMap((value) => [{ customerPhone: value }, { customerAltPhone: value }]),
    });
  }
  await takeGroup({ consignment: { consignmentId: { equals: query, mode: 'insensitive' } } });

  const nameWhere: Prisma.OrderWhereInput | null = search.namePartial
    ? {
        AND: [
          where,
          { customerName: { contains: search.namePartial, mode: 'insensitive' } },
          ...(seen.size > 0 ? [{ id: { notIn: [...seen] } }] : []),
        ],
      }
    : null;
  const nameTotal = nameWhere ? await prisma.order.count({ where: nameWhere }) : 0;
  const total = seen.size + nameTotal;

  const pageIds: string[] = [];
  let offset = (page - 1) * pageSize;
  let remaining = pageSize;
  for (const group of exactGroups) {
    if (remaining <= 0) break;
    if (offset >= group.length) {
      offset -= group.length;
      continue;
    }
    const slice = group.slice(offset, offset + remaining);
    pageIds.push(...slice);
    remaining -= slice.length;
    offset = 0;
  }
  if (remaining > 0 && nameWhere) {
    const nameRows = await prisma.order.findMany({
      where: nameWhere,
      select: { id: true },
      orderBy,
      skip: offset,
      take: remaining,
    });
    pageIds.push(...nameRows.map((row) => row.id));
  }
  return { total, pageIds };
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
  if (!scope && hasOnlySimplePreOrderFilters(params)) return preOrderStatusCountsRaw(params);
  const conditions = [...(scope?.conditions ?? await orderListConditions(params, false))];
  const query = params.q?.trim() ?? '';
  if (query) conditions.push(searchConditionFor(query));
  const where: Prisma.OrderWhereInput = { AND: conditions };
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
  packagedAt: true,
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
  packagedAt: true,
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
async function preOrderIdsByAvailability(
  availability: 'AVAILABLE' | 'UNAVAILABLE',
  storeIds: string[] | null,
): Promise<string[]> {
  const wanted = availability === 'AVAILABLE';
  // One pass over the pre-order lines of the in-scope stores. `hasLiveLine`
  // keeps the original first condition (the order carries a live
  // pre-order/hold line); `isShort` is true when any non-cancelled line does
  // not fit in the store's AVAILABLE balance once the line's own
  // PENDING/CONFIRMED booking is added back. A pre-order is available
  // exactly when it has a live line and no short line.
  //
  // The balance is reached with a plain LEFT JOIN instead of a correlated
  // subquery per line: the unique (stockItemId, bucket, storeId) constraint
  // guarantees at most one balance row per line, so the join cannot multiply
  // lines. The store scope is pushed into the CTE itself, so the resolved id
  // set — the only thing crossing back to Node — contains just this view's
  // pre-orders. (A single-query EXISTS inside the Prisma list query is not
  // expressible through Prisma's where DSL: the short-line test compares a
  // balance quantity to a line quantity across relations, which `where`
  // cannot state. The enclosing query still applies every ordinary filter,
  // and the prepared scope resolves this once per page render.)
  const rows = await prisma.$queryRaw<Array<{ id: string }>>(Prisma.sql`
    ${preOrderLiveCte(storeIds)}
    SELECT live."id"
    FROM live
    WHERE live."hasLiveLine" AND ${wanted ? Prisma.sql`live."isShort" IS NOT TRUE` : Prisma.sql`live."isShort" IS TRUE`}
  `);
  return rows.map((row) => row.id);
}

/** The shared pre-order classification CTE (see `preOrderIdsByAvailability`). */
function preOrderLiveCte(storeIds: string[] | null): Prisma.Sql {
  const scopeClause = storeIds && storeIds.length > 0
    ? Prisma.sql`AND o."storeId" IN (${Prisma.join(storeIds)})`
    : Prisma.empty;
  return Prisma.sql`
    WITH live AS (
      SELECT l."orderId" AS id,
             bool_or(l."status" IN (${Prisma.join(['PRE_ORDER', 'PENDING', 'CONFIRMED', 'ON_HOLD'].map((status) => Prisma.sql`${status}::"OrderLineStatus"`))})) AS "hasLiveLine",
             bool_or(
               COALESCE(b."quantity", 0)
               + CASE WHEN l."status" IN (${Prisma.join(['PENDING', 'CONFIRMED'].map((status) => Prisma.sql`${status}::"OrderLineStatus"`))}) THEN l."quantity" ELSE 0 END
               < l."quantity"
             ) AS "isShort"
      FROM "OrderLine" l
      JOIN "Order" o ON o."id" = l."orderId" AND o."status" = ${'PRE_ORDER'}::"OrderStatus" ${scopeClause}
      LEFT JOIN "InventoryBalance" b
        ON b."stockItemId" = l."stockItemId"
       AND b."storeId" = o."storeId"
       AND b."bucket" = ${'AVAILABLE'}::"InventoryBucket"
      WHERE l."status" <> ${'CANCELLED'}::"OrderLineStatus"
      GROUP BY l."orderId"
    )
  `;
}

function scopedStoreIdsFor(params: OrderListFilters): string[] | null {
  return params.storeId ? [params.storeId] : params.storeIds && params.storeIds.length > 0 ? params.storeIds : null;
}

function preOrderStatusClause(params: OrderListFilters): Prisma.Sql {
  if (params.statuses && params.statuses.length > 0) {
    return Prisma.sql`AND o."status" IN (${Prisma.join(params.statuses.map((status) => Prisma.sql`${status}::"OrderStatus"`))})`;
  }
  if (params.status && params.status !== 'ALL') {
    return Prisma.sql`AND o."status" = ${params.status}::"OrderStatus"`;
  }
  return Prisma.empty;
}

/**
 * The single-query fast path is used only when preorderAvailability is the
 * sole narrowing filter beyond store/status scope — the combination the
 * dashboard filter produces. Every other combination (search, dates, flags,
 * …) keeps the established id-set path, so parity is never at risk.
 */
function hasOnlySimplePreOrderFilters(params: OrderListFilters): boolean {
  return Boolean(params.preorderAvailability)
    && !params.q?.trim()
    && !params.lineStatus
    && !params.courierStatus
    && !params.settlement
    && !params.channel
    && !params.customerName
    && !params.district
    && params.isExchange === undefined
    && !params.courierProvider
    && !params.paymentStatus
    && !params.product
    && !params.from
    && !params.to
    && !params.holdByDate
    && !params.holdEnd
    && !params.flag;
}

/**
 * One statement decides the page AND the total: the classification CTE joins
 * the Order table inside the same query, applies the ordinary store/status
 * scope there, orders and limits in PostgreSQL — only the page's ids (at
 * most pageSize) cross back to Node instead of every matching pre-order id.
 */
async function preOrderPageRaw(
  params: OrderListFilters & { page: number; pageSize: number },
): Promise<{ pageIds: string[]; total: number }> {
  const wanted = params.preorderAvailability === 'AVAILABLE';
  const availabilityClause = wanted ? Prisma.sql`live."isShort" IS NOT TRUE` : Prisma.sql`live."isShort" IS TRUE`;
  const skip = (params.page - 1) * params.pageSize;
  const rows = await prisma.$queryRaw<Array<{ id: string; total: bigint }>>(Prisma.sql`
    ${preOrderLiveCte(scopedStoreIdsFor(params))}
    SELECT o."id" AS id, COUNT(*) OVER() AS total
    FROM live
    JOIN "Order" o ON o."id" = live."id"
    WHERE live."hasLiveLine" AND ${availabilityClause} ${preOrderStatusClause(params)}
    ORDER BY o."createdAt" DESC, o."id" DESC
    LIMIT ${params.pageSize} OFFSET ${skip}
  `);
  if (rows.length > 0) {
    return { pageIds: rows.map((row) => row.id), total: Number(rows[0]!.total) };
  }
  const counted = await prisma.$queryRaw<Array<{ total: bigint }>>(Prisma.sql`
    ${preOrderLiveCte(scopedStoreIdsFor(params))}
    SELECT COUNT(*) AS total
    FROM live
    JOIN "Order" o ON o."id" = live."id"
    WHERE live."hasLiveLine" AND ${availabilityClause} ${preOrderStatusClause(params)}
  `);
  return { pageIds: [], total: Number(counted[0]?.total ?? 0) };
}

async function preOrderStatusCountsRaw(params: OrderListFilters): Promise<Record<string, number>> {
  const wanted = params.preorderAvailability === 'AVAILABLE';
  const availabilityClause = wanted ? Prisma.sql`live."isShort" IS NOT TRUE` : Prisma.sql`live."isShort" IS TRUE`;
  const rows = await prisma.$queryRaw<Array<{ status: OrderStatus; count: bigint }>>(Prisma.sql`
    ${preOrderLiveCte(scopedStoreIdsFor(params))}
    SELECT o."status" AS status, COUNT(*) AS count
    FROM live
    JOIN "Order" o ON o."id" = live."id"
    WHERE live."hasLiveLine" AND ${availabilityClause}
    GROUP BY o."status"
  `);
  return Object.fromEntries(rows.map((row) => [row.status, Number(row.count)]));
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
  if (params.preorderAvailability) {
    const scopedStoreIds = params.storeId ? [params.storeId] : params.storeIds && params.storeIds.length > 0 ? params.storeIds : null;
    conditions.push({ id: { in: await preOrderIdsByAvailability(params.preorderAvailability, scopedStoreIds) } });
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
