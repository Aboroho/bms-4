import 'server-only';
import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import { NotFoundError } from '@/lib/errors';
import { dec, money, sum } from '@/lib/money';
import { parseBusinessDate } from '@/lib/dates';
import { ORDER_FINANCIAL_SELECT, courierCollectionKey, orderFinancialsFromRow } from '@/features/financials/server';
import { outstandingAfterCollections } from '@/features/financials/domain/order-financials';
import { courierCodCharge, courierNetReceived } from '@/features/financials/domain/courier-money';
import { PAYMENT_SELECT } from '../commands/payment-allocation';
import { can } from '@/lib/auth/authorize';

export type PaymentListFilters = {
  q?: string;
  provider?: string;
  status?: string;
  method?: string;
  createdFrom?: string;
  createdTo?: string;
  paidFrom?: string;
  paidTo?: string;
  /** 'unmatched' = has unmatched courier references; 'matched' = all references resolved. */
  matching?: string;
  /** 'any' = has a discrepancy. */
  discrepancy?: string;
  quick?: string;
  page: number;
  pageSize: number;
};

/**
 * SQL mirror of the courier-payment list filters.
 *
 * The list used to load every matching payment and all of its associations in
 * order to total them in Node, and it evaluated discrepancies against the
 * fetched page only. Both are now expressed in PostgreSQL so the totals, the
 * discrepancy filter and the count always describe the complete result set.
 * The Prisma `where` below stays the single source of business filtering; this
 * predicate is verified against it by the integration tests.
 */
function likePattern(value: string): string {
  return `%${value.replace(/([\\%_])/g, '\\$1')}%`;
}

function courierPaymentSqlPredicate(params: PaymentListFilters): Prisma.Sql {
  const fragments: Prisma.Sql[] = [Prisma.sql`TRUE`];
  if (params.provider) fragments.push(Prisma.sql`cp."provider" = ${params.provider}`);
  if (params.status) fragments.push(Prisma.sql`cp."status" = ${params.status}::"PaymentStatus"`);
  if (params.method) fragments.push(Prisma.sql`cp."method" = ${params.method}`);
  if (params.quick === 'UNVERIFIED') {
    fragments.push(Prisma.sql`(cp."status" = ${'UNVERIFIED'}::"PaymentStatus" OR cp."isVerified" = false)`);
  }
  if (params.quick === 'UNPAID') fragments.push(Prisma.sql`cp."status" = ${'UNPAID'}::"PaymentStatus"`);
  if (params.quick === 'PAID') fragments.push(Prisma.sql`cp."status" = ${'PAID'}::"PaymentStatus"`);
  if (params.quick === 'WARNINGS') {
    fragments.push(Prisma.sql`(
      cp."unmatchedOrderCount" > 0
      OR cp."isVerified" = false
      OR cp."verificationError" IS NOT NULL
      OR EXISTS (
        SELECT 1 FROM "OrderPaymentAssociation" a
        JOIN "Order" o ON o."id" = a."orderId"
        WHERE a."courierPaymentId" = cp."id" AND a."isActive" = true
          AND o."settlementStatus" = ${'UNSETTLED'}::"SettlementStatus"
      )
    )`);
  }
  if (params.createdFrom) fragments.push(Prisma.sql`cp."createdAt" >= ${parseBusinessDate(params.createdFrom)}`);
  if (params.createdTo) fragments.push(Prisma.sql`cp."createdAt" <= ${parseBusinessDate(params.createdTo)}`);
  if (params.paidFrom) fragments.push(Prisma.sql`cp."paidAt" >= ${parseBusinessDate(params.paidFrom)}`);
  if (params.paidTo) fragments.push(Prisma.sql`cp."paidAt" <= ${parseBusinessDate(params.paidTo)}`);
  const matching = params.matching?.toLowerCase();
  if (matching === 'unmatched') {
    fragments.push(Prisma.sql`(COALESCE(cp."unmatchedOrderCount", 0) > 0 OR cp."unallocatedAmount" > 0)`);
  } else if (matching === 'matched') {
    fragments.push(Prisma.sql`(
      EXISTS (SELECT 1 FROM "OrderPaymentAssociation" a WHERE a."courierPaymentId" = cp."id" AND a."isActive" = true)
      AND (cp."unmatchedOrderCount" = 0 OR cp."unmatchedOrderCount" IS NULL)
    )`);
  }
  if (params.q) {
    const pattern = likePattern(params.q);
    fragments.push(Prisma.sql`(
      cp."paymentId" ILIKE ${pattern} ESCAPE '\'
      OR cp."provider" ILIKE ${pattern} ESCAPE '\'
      OR EXISTS (
        SELECT 1 FROM "OrderPaymentAssociation" a
        JOIN "Order" o ON o."id" = a."orderId"
        WHERE a."courierPaymentId" = cp."id" AND o."code" ILIKE ${pattern} ESCAPE '\'
      )
      OR EXISTS (
        SELECT 1 FROM "OrderPaymentAssociation" a
        JOIN "Order" o ON o."id" = a."orderId"
        JOIN "CourierConsignment" c ON c."orderId" = o."id"
        WHERE a."courierPaymentId" = cp."id" AND c."consignmentId" ILIKE ${pattern} ESCAPE '\'
      )
    )`);
  }
  if (params.discrepancy?.toLowerCase() === 'any') {
    fragments.push(Prisma.sql`EXISTS (
      SELECT 1 FROM "OrderPaymentAssociation" a
      JOIN "Order" o ON o."id" = a."orderId"
      LEFT JOIN "OrderCollectable" oc ON oc."orderId" = o."id"
      WHERE a."courierPaymentId" = cp."id" AND a."isActive" = true AND a."isIncluded" = true
        AND a."amount" <> GREATEST(
          COALESCE(oc."amount", 0) - COALESCE((SELECT SUM(col."amount") FROM "OrderCollection" col WHERE col."orderId" = o."id"), 0),
          0
        )
    )`);
  }
  return Prisma.join(fragments, ' AND ');
}

/**
 * Spec 12.1 list.
 *
 * Row totals, unallocated amounts and return charges are aggregated by
 * PostgreSQL over the filtered set; the page itself stays paginated. Unallocated
 * money keeps the contract "received minus included matches, never negative"
 * per payment before summing, which is why it uses a per-payment CTE rather than
 * a single flat aggregate.
 */
export async function listCourierPayments(params: PaymentListFilters) {
  const conditions: Prisma.CourierPaymentWhereInput[] = [];
  if (params.provider) conditions.push({ provider: params.provider });
  if (params.status) conditions.push({ status: params.status as never });
  if (params.method) conditions.push({ method: params.method });
  if (params.quick === 'UNVERIFIED') conditions.push({ OR: [{ status: 'UNVERIFIED' }, { isVerified: false }] });
  if (params.quick === 'UNPAID') conditions.push({ status: 'UNPAID' });
  if (params.quick === 'PAID') conditions.push({ status: 'PAID' });
  if (params.quick === 'WARNINGS') {
    conditions.push({
      OR: [
        { unmatchedOrderCount: { gt: 0 } },
        { isVerified: false },
        { verificationError: { not: null } },
        { associations: { some: { isActive: true, order: { settlementStatus: 'UNSETTLED' } } } },
      ],
    });
  }
  if (params.createdFrom) conditions.push({ createdAt: { gte: parseBusinessDate(params.createdFrom) } });
  if (params.createdTo) conditions.push({ createdAt: { lte: parseBusinessDate(params.createdTo) } });
  if (params.paidFrom) conditions.push({ paidAt: { gte: parseBusinessDate(params.paidFrom) } });
  if (params.paidTo) conditions.push({ paidAt: { lte: parseBusinessDate(params.paidTo) } });
  const matching = params.matching?.toLowerCase();
  if (matching === 'unmatched') {
    conditions.push({ OR: [{ unmatchedOrderCount: { gt: 0 } }, { unallocatedAmount: { gt: 0 } }] });
  } else if (matching === 'matched') {
    conditions.push({
      associations: { some: { isActive: true } },
      OR: [{ unmatchedOrderCount: 0 }, { unmatchedOrderCount: null }],
    });
  }
  if (params.q) {
    conditions.push({
      OR: [
        { paymentId: { contains: params.q, mode: 'insensitive' } },
        { provider: { contains: params.q, mode: 'insensitive' } },
        { associations: { some: { order: { code: { contains: params.q, mode: 'insensitive' } } } } },
        { associations: { some: { order: { consignment: { is: { consignmentId: { contains: params.q, mode: 'insensitive' } } } } } } },
      ],
    });
  }
  const where: Prisma.CourierPaymentWhereInput = conditions.length > 0 ? { AND: conditions } : {};
  const discrepancyOnly = params.discrepancy?.toLowerCase() === 'any';
  const predicate = courierPaymentSqlPredicate(params);
  const [totalResult, summaryResult] = await Promise.all([
    discrepancyOnly
      ? prisma.$queryRaw<Array<{ total: bigint | number }>>(Prisma.sql`
          SELECT COUNT(*)::bigint AS total FROM "CourierPayment" cp WHERE ${predicate}
        `)
      : prisma.courierPayment.count({ where }),
    prisma.$queryRaw<Array<{ amount: Prisma.Decimal | string | null; unallocated: Prisma.Decimal | string | null; returnCharge: Prisma.Decimal | string | null }>>(Prisma.sql`
      -- A lateral aggregate per payment keeps the matched total on the
      -- (courierPaymentId) index. The previous CTE join had no usable
      -- distribution and degraded to a quadratic nested loop
      -- (2.4M join-filter comparisons, 0.5 s at 2.2k payments).
      WITH filtered AS MATERIALIZED (
        SELECT cp."id",
               COALESCE(cp."apiTotalReceived", cp."amount") AS received,
               cp."returnCharge" AS "returnCharge"
        FROM "CourierPayment" cp
        WHERE ${predicate}
      )
      SELECT COALESCE(SUM(f.received), 0) AS amount,
             COALESCE(SUM(GREATEST(f.received - COALESCE(m.total, 0), 0)), 0) AS unallocated,
             COALESCE(SUM(COALESCE(f."returnCharge", 0)), 0) AS "returnCharge"
      FROM filtered f
      LEFT JOIN LATERAL (
        SELECT SUM(a."amount") AS total
        FROM "OrderPaymentAssociation" a
        WHERE a."courierPaymentId" = f."id" AND a."isActive" = true AND a."isIncluded" = true
      ) m ON TRUE
    `),
  ]);
  const total = discrepancyOnly
    ? Number((totalResult as Array<{ total: bigint | number }>)[0]?.total ?? 0)
    : (totalResult as number);
  const aggregate = summaryResult[0] ?? { amount: 0, unallocated: 0, returnCharge: 0 };
  const totals = {
    _sum: {
      amount: money(dec(aggregate.amount ?? 0)),
      unallocatedAmount: money(dec(aggregate.unallocated ?? 0)),
      returnCharge: money(dec(aggregate.returnCharge ?? 0)),
    },
  };

  let pageIds: string[] | null = null;
  if (discrepancyOnly) {
    // Only the visible page of ids is materialized; the Prisma read below then
    // fetches those rows with their nested display fields.
    const idRows = await prisma.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      SELECT cp."id" FROM "CourierPayment" cp
      WHERE ${predicate}
      ORDER BY cp."paidAt" DESC, cp."createdAt" DESC, cp."id" DESC
      LIMIT ${params.pageSize} OFFSET ${(params.page - 1) * params.pageSize}
    `);
    pageIds = idRows.map((row) => row.id);
  }
  const rows = pageIds && pageIds.length === 0
    ? []
    : await prisma.courierPayment.findMany({
        where: pageIds ? { id: { in: pageIds } } : where,
        skip: pageIds ? 0 : (params.page - 1) * params.pageSize,
        take: params.pageSize,
        orderBy: [{ paidAt: 'desc' }, { createdAt: 'desc' }],
        select: {
          ...PAYMENT_SELECT,
          _count: { select: { associations: { where: { isActive: true, isIncluded: true } } } },
          associations: {
            where: { isActive: true },
            select: {
              isIncluded: true,
              amount: true,
              order: {
                select: {
                  code: true,
                  settlementStatus: true,
                  courierStatus: true,
                  collectable: { select: { amount: true } },
                  collections: { select: { amount: true } },
                },
              },
            },
          },
        },
      });
  const orderedRows = pageIds
    ? pageIds.map((id) => rows.find((row) => row.id === id)).filter((row): row is (typeof rows)[number] => Boolean(row))
    : rows;
  return { rows: orderedRows, total, totals };
}

/**
 * Counts for the quick filters, so each chip can show how much work it holds.
 * One aggregate pass instead of five sequential counts.
 */
export async function paymentQuickCounts(): Promise<Record<string, number>> {
  const [row] = await prisma.$queryRaw<Array<{
    all: bigint | number;
    unverified: bigint | number;
    unpaid: bigint | number;
    paid: bigint | number;
    warnings: bigint | number;
  }>>(Prisma.sql`
    SELECT
      COUNT(*) AS all,
      COUNT(*) FILTER (WHERE cp."status" = ${'UNVERIFIED'}::"PaymentStatus" OR cp."isVerified" = false) AS unverified,
      COUNT(*) FILTER (WHERE cp."status" = ${'UNPAID'}::"PaymentStatus") AS unpaid,
      COUNT(*) FILTER (WHERE cp."status" = ${'PAID'}::"PaymentStatus") AS paid,
      COUNT(*) FILTER (WHERE
        cp."unmatchedOrderCount" > 0
        OR cp."isVerified" = false
        OR cp."verificationError" IS NOT NULL
        OR EXISTS (
          SELECT 1 FROM "OrderPaymentAssociation" a
          JOIN "Order" o ON o."id" = a."orderId"
          WHERE a."courierPaymentId" = cp."id" AND a."isActive" = true
            AND o."settlementStatus" = ${'UNSETTLED'}::"SettlementStatus"
        )
      ) AS warnings
    FROM "CourierPayment" cp
  `);
  return {
    ALL: Number(row?.all ?? 0),
    UNVERIFIED: Number(row?.unverified ?? 0),
    UNPAID: Number(row?.unpaid ?? 0),
    PAID: Number(row?.paid ?? 0),
    WARNINGS: Number(row?.warnings ?? 0),
  };
}

/**
 * Warning chips for one payment (spec 12.1/12.4). Kept next to the list because
 * the list, the detail page and the order page must never disagree about why a
 * payment needs attention.
 */
export function paymentWarnings(payment: {
  isVerified: boolean;
  status: string;
  verificationError?: string | null;
  unmatchedOrderCount?: number | null;
  associations?: Array<{ isIncluded?: boolean; amount: Prisma.Decimal | number | string; order: { collectable: { amount: Prisma.Decimal } | null; collections: Array<{ amount: Prisma.Decimal }>; settlementStatus: string } }>;
}): Array<'Unmatched' | 'Discrepancy' | 'Unverified'> {
  const warnings: Array<'Unmatched' | 'Discrepancy' | 'Unverified'> = [];
  if ((payment.unmatchedOrderCount ?? 0) > 0) warnings.push('Unmatched');
  if (!payment.isVerified || payment.status === 'UNVERIFIED' || payment.verificationError) warnings.push('Unverified');
  // A discrepancy is the courier paying something other than what the order owes.
  const differs = (payment.associations ?? []).some((entry) =>
    entry.isIncluded !== false && !dec(entry.amount).equals(dueForOrder(entry.order)),
  );
  if (differs) warnings.push('Discrepancy');
  return warnings;
}

export type PaymentRow = Awaited<ReturnType<typeof listCourierPayments>>['rows'][number];

export type PaymentLevelSourceLabel = 'PAYMENT_API' | 'CONSIGNMENT_ROWS' | 'CARRIED_FORWARD' | 'MANUAL' | 'NOT_REPORTED';

const PAYMENT_LEVEL_SOURCE_LABELS: Record<PaymentLevelSourceLabel, string> = {
  PAYMENT_API: 'Courier payment API',
  CONSIGNMENT_ROWS: 'Courier API consignment rows (payment total not reported)',
  CARRIED_FORWARD: 'Last reported by the courier (not in the latest response)',
  MANUAL: 'Entered manually',
  NOT_REPORTED: 'Not reported',
};

export async function getCourierPayment(id: string) {
  const payment = await prisma.courierPayment.findUnique({
    where: { id },
    select: {
      ...PAYMENT_SELECT,
      metadata: true,
      associations: {
        orderBy: { createdAt: 'asc' },
        select: {
          id: true,
          amount: true,
          isActive: true,
          isIncluded: true,
          inclusionChangedAt: true,
          inclusionReason: true,
          inclusionActorName: true,
          matchedBy: true,
          courierReference: true,
          actorName: true,
          createdAt: true,
          replacedAt: true,
          replacedReason: true,
          order: {
            select: {
              ...ORDER_FINANCIAL_SELECT,
              customerName: true,
              customerPhone: true,
              deliveryDistrict: true,
              courierStatus: true,
              settlementStatus: true,
              consignment: { select: { consignmentId: true, codAmount: true } },
            },
          },
        },
      },
    },
  });
  if (!payment) throw new NotFoundError('Courier payment');

  /*
   * Every displayed figure is read from this payment's own consignment records:
   * the `COURIER` collection keyed by provider + payment + consignment, and the
   * `COURIER`/`MANUAL`/`SYSTEM` charges with the same key prefix. The order's
   * collectable amount, its pre-collected/online money and the payment batch are
   * never used, and a missing courier value stays missing (never zero).
   */
  const associations = payment.associations.map((association) => {
    const financials = orderFinancialsFromRow(association.order);
    const consignmentId = association.order.consignment?.consignmentId ?? null;
    const key = consignmentId ? courierCollectionKey(payment.provider, payment.paymentId, consignmentId) : null;
    const collection = key ? association.order.collections.find((entry) => entry.source === 'COURIER' && entry.sourceKey === key) : undefined;
    const charges = key
      ? association.order.charges.filter((entry) => entry.sourceKey === key || entry.sourceKey?.startsWith(`${key}:`))
      : [];
    const delivery = charges.find((entry) => entry.chargeType === 'COURIER_DELIVERY') ?? null;
    const collected = collection ? money(dec(collection.amount)) : null;
    const deliveryCharge = delivery ? money(dec(delivery.amount)) : null;
    const deliveryMetadata = delivery?.metadata && typeof delivery.metadata === 'object'
      ? (delivery.metadata as Prisma.JsonObject)
      : null;
    const deliveryProvisional = deliveryMetadata?.provisional === true;
    const collectionMetadata = collection?.metadata && typeof collection.metadata === 'object'
      ? (collection.metadata as Prisma.JsonObject)
      : null;
    const cancelled = collectionMetadata?.cancelled === true;
    const codCharge = courierCodCharge(collected, deliveryCharge);
    const netReceived = courierNetReceived(collected, deliveryCharge, codCharge);
    return {
      ...association,
      receivedFromCourier: netReceived,
      reconciliationDisplay: {
        collected,
        deliveryCharge,
        codCharge,
        netReceived,
        deliveryProvisional,
        cancelled,
        providerStatus: typeof collectionMetadata?.providerStatus === 'string' ? collectionMetadata.providerStatus : null,
        collectionSource: collected === null ? 'NOT_REPORTED' as const : 'COURIER_API' as const,
        deliverySource: deliveryCharge === null ? 'NOT_REPORTED' as const : delivery?.source === 'MANUAL' ? 'MANUAL' as const : 'COURIER_API' as const,
        codSource: codCharge === null ? 'NOT_REPORTED' as const : 'DERIVED' as const,
      },
      financials,
    };
  });
  const activeAssociations = associations.filter((association) => association.isActive);
  const includedAssociations = activeAssociations.filter((association) => association.isIncluded);
  const removedAssociations = associations.filter((association) => !association.isActive);
  const ordersCollected = money(sum(includedAssociations.map((association) => association.financials.totalCollected)));
  const ordersReceived = money(sum(includedAssociations.map((association) => association.amount)));

  /*
   * Payment-level figures and order-level figures are different sources and are
   * never blended: the first is what the courier said about the whole payment,
   * the second is what the matched orders' own financial records add up to.
   *
   * `paymentLevelSources` is written when the snapshot is saved. Older rows and
   * manually recorded payments have no marker, so they fall back to what the row
   * itself implies: an API status means the courier reported it, otherwise the
   * amount was typed in by a user.
   */
  const metadataObject = payment.metadata && typeof payment.metadata === 'object' && !Array.isArray(payment.metadata)
    ? (payment.metadata as Prisma.JsonObject)
    : null;
  const savedSources = metadataObject?.paymentLevelSources && typeof metadataObject.paymentLevelSources === 'object' && !Array.isArray(metadataObject.paymentLevelSources)
    ? (metadataObject.paymentLevelSources as Prisma.JsonObject)
    : null;
  const reportedByApi = payment.apiStatus !== null;
  const figure = (
    key: 'collected' | 'received' | 'deliveryCharge' | 'codCharge' | 'otherCharge' | 'returnCharge',
    amount: Prisma.Decimal | null,
  ): { amount: Prisma.Decimal | null; source: PaymentLevelSourceLabel; sourceLabel: string } => {
    if (amount === null) return { amount: null, source: 'NOT_REPORTED', sourceLabel: 'Not reported by the courier' };
    const saved = typeof savedSources?.[key] === 'string' ? savedSources[key] as PaymentLevelSourceLabel : null;
    const source: PaymentLevelSourceLabel = saved ?? (reportedByApi ? 'PAYMENT_API' : 'MANUAL');
    return { amount, source, sourceLabel: PAYMENT_LEVEL_SOURCE_LABELS[source] };
  };
  const paymentLevel = {
    collected: figure('collected', payment.apiTotalCollected),
    received: figure('received', payment.apiTotalReceived ?? (reportedByApi ? null : payment.amount)),
    deliveryCharge: figure('deliveryCharge', payment.deliveryCharge),
    codCharge: figure('codCharge', payment.codCharge),
    otherCharge: figure('otherCharge', payment.otherCharge),
    returnCharge: figure('returnCharge', payment.returnCharge),
  };
  const replaced = await prisma.orderPaymentAssociation.findMany({
    where: { courierPaymentId: id, isActive: false },
    orderBy: { replacedAt: 'desc' },
    select: { id: true, replacedAt: true, replacedReason: true, actorName: true, order: { select: { id: true, code: true } } },
  });
  return {
    ...payment,
    associations,
    matchedOrderCount: includedAssociations.length,
    removedOrderCount: Math.max(payment.removedOrderCount ?? 0, removedAssociations.length),
    inactiveAssociations: removedAssociations,
    financialSummary: { ordersCollected, ordersReceived },
    paymentLevel,
    replaced,
  };
}

/** What the courier should have collected for an order, after money already received. */
export function dueForOrder(order: {
  collectable: { amount: Prisma.Decimal } | null;
  collections: Array<{ amount: Prisma.Decimal }>;
}): Prisma.Decimal {
  return outstandingAfterCollections(
    order.collectable?.amount ?? null,
    sum(order.collections.map((collection) => collection.amount)),
  );
}
