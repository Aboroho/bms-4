import 'server-only';

import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import {
  recordCacheBackendError,
  recordOrderCacheMetric,
  withCacheBackend,
} from '@/lib/cache';
import { isValidPhone, normalizePhone } from '@/lib/validation/phone';
import { recordRequestMeasurement, recordRuntimeOperation } from '@/lib/db-query-profiler';
import {
  createOrderDetailCache,
  mergeOrderCacheIndexRefs,
  orderCacheIndexKeys,
  parseOrderCacheIndexRefs,
  type OrderCacheIndexRefs,
  type OrderCacheState,
} from '@/features/orders/infrastructure/cache/order-cache-core';
import { createRedisOrderDetailCacheStore } from '@/features/orders/infrastructure/cache/order-cache-redis';

const ORDER_DETAIL_SELECT = {
  id: true,
  code: true,
  channel: true,
  orderDate: true,
  holdUntil: true,
  createdAt: true,
  labels: {
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    select: { id: true, text: true, type: true, source: true, createdByName: true, createdAt: true },
  },
  confirmedAt: true,
  packagedAt: true,
  dispatchedAt: true,
  deliveredAt: true,
  cancelledAt: true,
  status: true,
  courierStatus: true,
  settlementStatus: true,
  storeId: true,
  customerId: true,
  customerName: true,
  customerPhone: true,
  customerAltPhone: true,
  deliveryAddress: true,
  deliveryDistrict: true,
  deliveryUpazila: true,
  deliveryNote: true,
  internalNote: true,
  courierNote: true,
  grossAmount: true,
  lineDiscountTotal: true,
  orderDiscountType: true,
  orderDiscountValue: true,
  orderDiscountAmount: true,
  deliveryCharge: true,
  isPriceOverridden: true,
  // Authoritative money records; Order itself only stores pricing inputs.
  collectable: { select: { amount: true, computedAt: true } },
  collections: {
    orderBy: { collectedAt: 'asc' },
    select: { id: true, amount: true, source: true, paymentMethod: true, externalRef: true, collectedAt: true, recordedByName: true },
  },
  charges: {
    orderBy: { chargedAt: 'asc' },
    select: { id: true, amount: true, chargeType: true, source: true, externalRef: true, chargedAt: true },
  },
  attentionNeeded: true,
  attentionNeededAt: true,
  attentionNeededResolvedAt: true,
  attentionNeededResolvedById: true,
  attentionNeededResolution: true,
  courierSyncStatus: true,
  version: true,
  isExchange: true,
  originalOrderId: true,
  cancelReason: true,
  customer: { select: { id: true, code: true, name: true, primaryPhone: true, altPhone: true, status: true } },
  store: { select: { id: true, name: true } },
  lines: {
    orderBy: [{ position: 'asc' }, { id: 'asc' }],
    select: {
      id: true,
      stockItemId: true,
      // Catalogue identity behind the stock item, batched with the line read
      // (no per-line query): the order-detail line editor needs the owning
      // product and the variant's structured attribute selection to offer
      // in-place attribute editing. Additive select — cache entries written
      // before this field existed simply lack it and the editor degrades to
      // the historical snapshot label/chips.
      stockItem: {
        select: {
          productId: true,
          variant: {
            select: {
              attributes: {
                select: { attributeId: true, attributeValueId: true },
              },
            },
          },
        },
      },
      productTitle: true,
      variantLabel: true,
      sku: true,
      imageUrl: true,
      productType: true,
      listPrice: true,
      quantity: true,
      unitPrice: true,
      productCostSnapshot: true,
      isPriceOverridden: true,
      discountType: true,
      discountValue: true,
      lineDiscount: true,
      lineTotal: true,
      status: true,
      returnedQuantity: true,
      exchangedQuantity: true,
      transitStoreId: true,
      sourceOrderLineId: true,
      splitFromPosition: true,
      // position + metadata are also read by the return-context projection, so
      // the order-detail page can derive that context from this aggregate
      // instead of re-reading the whole order (see order-detail-page.ts).
      position: true,
      metadata: true,
      createdAt: true,
      attributesSnapshot: true,
    },
  },
  statusHistory: {
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: 250,
    select: { id: true, fromStatus: true, toStatus: true, scope: true, orderLineId: true, quantity: true, reason: true, note: true, actorId: true, actorName: true, createdAt: true, isSystem: true },
  },
  deliveries: {
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: 250,
    select: { id: true, event: true, detail: true, actorId: true, actorName: true, createdAt: true, isSystem: true },
  },
  consignment: {
    select: {
      id: true,
      provider: true,
      consignmentId: true,
      trackingCode: true,
      trackingUrl: true,
      status: true,
      codAmount: true,
      note: true,
      // Carries the booking-time service alert (metadata.serviceAlert) shown
      // on the courier section of the order detail page.
      metadata: true,
      submittedAt: true,
      cancelledAt: true,
    },
  },
  refunds: {
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: 250,
    select: { id: true, code: true, amount: true, method: true, reasonKind: true, isOverride: true, refundDate: true, actorName: true, note: true },
  },
  returnEntries: {
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: 250,
    // orderLineId/transitStoreId/actorName: the return-context projection reads
    // these, so they ride along on the aggregate (additive) instead of forcing a
    // second order read on every order-detail page load.
    select: { id: true, code: true, orderLineId: true, quantity: true, reasonKind: true, status: true, transitStoreId: true, actorName: true, note: true, createdAt: true },
  },
  exchangeLinks: {
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: 250,
    select: { id: true, quantity: true, status: true, exchangeOrderId: true, originalLineId: true, transitStoreId: true, actorName: true, acceptedAt: true, acceptedByName: true },
  },
  exchangeLinksAsNew: {
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: 250,
    select: {
      id: true,
      quantity: true,
      status: true,
      acceptedAt: true,
      originalUnitCostSnapshot: true,
      originalCostSnapshot: true,
    },
  },
  paymentAssociations: {
    where: { isActive: true },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    select: {
      id: true,
      amount: true,
      matchedBy: true,
      createdAt: true,
      courierPayment: { select: { id: true, paymentId: true, paidAt: true, amount: true, status: true } },
    },
  },
  originalOrder: { select: { id: true, code: true, status: true } },
  exchangeOrders: {
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: 100,
    select: {
      id: true,
      code: true,
      status: true,
      // storeId/orderDate are what the return-context projection reads from an
      // exchange order; including them lets that context be derived from this
      // aggregate. Additive only.
      storeId: true,
      orderDate: true,
      collectable: { select: { amount: true } },
      lines: {
        orderBy: [{ position: 'asc' }, { id: 'asc' }],
        // The replacement order's own line snapshots for the Exchange
        // relationship section — image, prices and the line's own status.
        select: { id: true, sku: true, productTitle: true, variantLabel: true, imageUrl: true, quantity: true, status: true, unitPrice: true, lineTotal: true },
      },
    },
  },
  ecommerceOrder: {
    select: {
      id: true,
      externalOrderId: true,
      isTest: true,
      createdAt: true,
      site: { select: { id: true, name: true, slug: true } },
    },
  },
  ecommerceTrackingLogs: {
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: 100,
    select: { id: true, eventType: true, status: true, attempts: true, nextAttemptAt: true, lastHttpStatus: true, deliveredAt: true, createdAt: true, updatedAt: true },
  },
  ecommerceTrackingEvents: {
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: 100,
    select: { id: true, platform: true, eventName: true, status: true, attempts: true, nextAttemptAt: true, lastHttpStatus: true, deliveredAt: true, createdAt: true, updatedAt: true },
  },
} satisfies Prisma.OrderSelect;

type OrderDetailAggregate = Prisma.OrderGetPayload<{ select: typeof ORDER_DETAIL_SELECT }>;

type OrderCacheStateRow = {
  generation: bigint;
  isDeleted: boolean;
  indexRefs: Prisma.JsonValue | null;
};

function isCacheEnabled(): boolean {
  return process.env.CACHE_ENABLED?.trim().toLowerCase() === 'true';
}

function cacheKeySecret(): string | null {
  const secret = process.env.BETTER_AUTH_SECRET?.trim();
  return secret && secret.length >= 32 ? secret : null;
}

function maxEntryBytes(): number {
  const value = Number(process.env.ORDER_CACHE_MAX_ENTRY_BYTES ?? 2 * 1024 * 1024);
  return Number.isInteger(value) && value >= 1_024 && value <= 10 * 1024 * 1024 ? value : 2 * 1024 * 1024;
}

function asCacheState(row: OrderCacheStateRow | null): OrderCacheState | null {
  return row ? { generation: row.generation, isDeleted: row.isDeleted, indexRefs: row.indexRefs } : null;
}

async function readOrderCacheState(orderId: string): Promise<OrderCacheState | null> {
  const row = await prisma.orderCacheOutbox.findUnique({
    where: { orderId },
    select: { generation: true, isDeleted: true, indexRefs: true },
  });
  return asCacheState(row);
}

async function loadOrderDetailSnapshot(orderId: string): Promise<{ aggregate: OrderDetailAggregate | null; state: OrderCacheState | null }> {
  return prisma.$transaction(async (tx) => {
    const [aggregate, state] = await Promise.all([
      tx.order.findUnique({ where: { id: orderId }, select: ORDER_DETAIL_SELECT }),
      tx.orderCacheOutbox.findUnique({ where: { orderId }, select: { generation: true, isDeleted: true, indexRefs: true } }),
    ]);
    return { aggregate, state: asCacheState(state) };
  }, {
    isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
    maxWait: 10_000,
    timeout: 30_000,
  });
}

async function saveOrderCacheIndexRefs(orderId: string, generation: string, refs: OrderCacheIndexRefs): Promise<boolean> {
  const result = await prisma.orderCacheOutbox.updateMany({
    where: { orderId, generation: BigInt(generation), isDeleted: false },
    data: { indexRefs: refs as unknown as Prisma.InputJsonValue, updatedAt: new Date() },
  });
  return result.count === 1;
}

const orderDetailCache = createOrderDetailCache<OrderDetailAggregate>({
  enabled: isCacheEnabled,
  secret: cacheKeySecret,
  prefix: () => process.env.CACHE_PREFIX?.trim() || 'bms',
  store: async () => {
    const result = await withCacheBackend((backend, prefix) => createRedisOrderDetailCacheStore(backend, prefix));
    return result.available ? result.value : null;
  },
  readState: readOrderCacheState,
  loadSnapshot: loadOrderDetailSnapshot,
  saveIndexRefs: saveOrderCacheIndexRefs,
  indexValues: (aggregate) => ({
    phones: [
      aggregate.customerPhone,
      aggregate.customerAltPhone,
      aggregate.customer?.primaryPhone,
      aggregate.customer?.altPhone,
    ].filter((phone): phone is string => typeof phone === 'string' && Boolean(normalizePhone(phone)?.trim())),
    consignments: aggregate.consignment?.consignmentId
      ? [{ provider: aggregate.consignment.provider, id: aggregate.consignment.consignmentId }]
      : [],
  }),
  maxEntryBytes: maxEntryBytes(),
  recordMetric: (name) => {
    if (name === 'backendErrors') recordCacheBackendError();
    else recordOrderCacheMetric(name);
  },
});

export async function getOrderDetailAggregate(orderId: string): Promise<OrderDetailAggregate | null> {
  // This is best-effort. The persistent generation check below still prevents a
  // pending Redis invalidation from making an old aggregate eligible for a hit.
  await processOrderCacheOutboxThrottled(25).catch(() => undefined);
  return orderDetailCache.getOrLoad(orderId);
}

export async function getCachedOrderIdById(orderId: string): Promise<string | null> {
  await processOrderCacheOutboxThrottled(25).catch(() => undefined);
  const indexedId = await orderDetailCache.readCachedOrderIdById(orderId);
  if (!indexedId) return null;
  const order = await prisma.order.findUnique({ where: { id: indexedId }, select: { id: true } });
  return order?.id === orderId ? order.id : null;
}

export async function getCachedOrderIdByCode(code: string): Promise<string | null> {
  await processOrderCacheOutboxThrottled(25).catch(() => undefined);
  const normalizedCode = code.trim().toUpperCase();
  const indexedId = await orderDetailCache.readCachedOrderIdByCode(normalizedCode);
  if (!indexedId) return null;
  const order = await prisma.order.findUnique({ where: { id: indexedId }, select: { id: true, code: true } });
  return order?.code.toUpperCase() === normalizedCode ? order.id : null;
}

/** Candidate IDs only; PostgreSQL rechecks the current normalized phone values. */
export async function getCachedOrderIdsByPhone(phone: string): Promise<string[] | null> {
  await processOrderCacheOutboxThrottled(25).catch(() => undefined);
  const normalized = normalizePhone(phone)?.trim();
  if (!normalized) return [];
  const candidates = await orderDetailCache.readCachedOrderIdsByPhone(normalized);
  if (!candidates?.length) return candidates;
  const current = await prisma.order.findMany({
    where: { id: { in: candidates } },
    select: {
      id: true,
      customerPhone: true,
      customerAltPhone: true,
      customer: { select: { primaryPhone: true, altPhone: true } },
    },
  });
  return current.filter((order) => [order.customerPhone, order.customerAltPhone, order.customer?.primaryPhone, order.customer?.altPhone]
    .some((value) => value && normalizePhone(value)?.trim() === normalized)).map((order) => order.id);
}

/** Candidate IDs only; PostgreSQL rechecks the active provider/consignment pair. */
export async function getCachedOrderIdsByConsignment(provider: string, consignmentId: string): Promise<string[] | null> {
  await processOrderCacheOutboxThrottled(25).catch(() => undefined);
  const normalizedProvider = provider.trim().toLowerCase();
  const normalizedId = consignmentId.trim();
  if (!normalizedProvider || !normalizedId) return [];
  const candidates = await orderDetailCache.readCachedOrderIdsByConsignment(normalizedProvider, normalizedId);
  if (!candidates?.length) return candidates;
  const current = await prisma.order.findMany({
    where: { id: { in: candidates } },
    select: { id: true, consignment: { select: { provider: true, consignmentId: true } } },
  });
  return current.filter((order) => order.consignment?.provider.trim().toLowerCase() === normalizedProvider && order.consignment.consignmentId?.trim() === normalizedId)
    .map((order) => order.id);
}

async function claimOrderCacheOutbox(limit: number, leaseToken: string) {
  const boundedLimit = Math.max(1, Math.min(250, Math.floor(limit)));
  return prisma.$transaction((tx) => tx.$queryRaw<Array<{
    orderId: string;
    generation: bigint;
    isDeleted: boolean;
    indexRefs: Prisma.JsonValue | null;
    attempts: number;
  }>>(Prisma.sql`
    WITH selected AS (
      SELECT "orderId"
      FROM "OrderCacheOutbox"
      WHERE "isPending" = true
        AND ("leaseUntil" IS NULL OR "leaseUntil" <= CURRENT_TIMESTAMP)
      ORDER BY "updatedAt" ASC, "orderId" ASC
      FOR UPDATE SKIP LOCKED
      LIMIT ${boundedLimit}
    )
    UPDATE "OrderCacheOutbox" AS queue
    SET "leaseToken" = ${leaseToken},
        "leaseUntil" = CURRENT_TIMESTAMP + INTERVAL '30 seconds',
        "attempts" = queue."attempts" + 1,
        "lastError" = NULL
    FROM selected
    WHERE queue."orderId" = selected."orderId"
    RETURNING queue."orderId", queue."generation", queue."isDeleted", queue."indexRefs", queue."attempts"
  `), { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
}

async function markOrderCacheOutboxDone(orderId: string, generation: bigint, leaseToken: string): Promise<void> {
  await prisma.$executeRaw(Prisma.sql`
    UPDATE "OrderCacheOutbox"
    SET "processedGeneration" = GREATEST("processedGeneration", ${generation}),
        "isPending" = ("generation" > ${generation}),
        "leaseToken" = NULL,
        "leaseUntil" = NULL,
        "lastError" = NULL,
        "updatedAt" = CURRENT_TIMESTAMP
    WHERE "orderId" = ${orderId} AND "leaseToken" = ${leaseToken}
  `);
}

async function releaseOrderCacheOutbox(orderId: string, leaseToken: string, attempts: number): Promise<void> {
  const delaySeconds = Math.min(300, 5 * 2 ** Math.min(Math.max(attempts - 1, 0), 6));
  await prisma.$executeRaw(Prisma.sql`
    UPDATE "OrderCacheOutbox"
    SET "leaseToken" = NULL,
        "leaseUntil" = CURRENT_TIMESTAMP + make_interval(secs => ${delaySeconds}),
        "lastError" = 'redis-operation-failed',
        "updatedAt" = CURRENT_TIMESTAMP
    WHERE "orderId" = ${orderId} AND "leaseToken" = ${leaseToken}
  `).catch(() => undefined);
}

/**
 * Opportunistic drain used on read paths.
 *
 * Every order read used to claim and process a batch, which made a simple page
 * view pay for a transaction and up to 25 Redis invalidations. The durable
 * outbox is still drained after every committed write, and the periodic worker
 * still runs; this wrapper only prevents *concurrent reads* from stampeding the
 * same queue. Skipping a drain never makes an obsolete entry valid: the
 * PostgreSQL generation check and the pending row remain authoritative until a
 * drain (post-commit, worker, or the next interval) processes it.
 */
let lastOpportunisticDrainAt = 0;
export async function processOrderCacheOutboxThrottled(limit = 25): Promise<number> {
  const configured = Number(process.env.ORDER_CACHE_OUTBOX_OPPORTUNISTIC_MS ?? 500);
  const intervalMs = Number.isInteger(configured) && configured >= 0 && configured <= 5_000 ? configured : 500;
  const now = Date.now();
  if (now - lastOpportunisticDrainAt < intervalMs) return 0;
  lastOpportunisticDrainAt = now;
  return processOrderCacheOutbox(limit);
}

/** Pending outbox rows; used by health checks and the performance report. */
export async function orderCacheOutboxBacklog(): Promise<number> {
  return prisma.orderCacheOutbox.count({ where: { isPending: true } });
}

export async function processOrderCacheOutbox(limit = 50): Promise<number> {
  const startedAt = performance.now();
  const secret = cacheKeySecret();
  if (!isCacheEnabled() || !secret) return 0;
  const connected = await withCacheBackend((backend, prefix) => createRedisOrderDetailCacheStore(backend, prefix));
  if (!connected.available) return 0;

  const leaseToken = randomUUID();
  const leases = await claimOrderCacheOutbox(limit, leaseToken);
  let processed = 0;
  for (let index = 0; index < leases.length; index += 1) {
    const lease = leases[index];
    const fallbackRefs = orderCacheIndexKeys({ orderId: lease.orderId, prefix: process.env.CACHE_PREFIX?.trim() || 'bms', secret });
    const refs = mergeOrderCacheIndexRefs(parseOrderCacheIndexRefs(lease.indexRefs), fallbackRefs);
    try {
      await connected.value.invalidateOrder({
        orderId: lease.orderId,
        generation: String(lease.generation),
        isDeleted: lease.isDeleted,
        refs,
        ttlSeconds: 30 * 24 * 60 * 60,
      });
      await markOrderCacheOutboxDone(lease.orderId, lease.generation, leaseToken);
      recordOrderCacheMetric('orderInvalidations');
      processed += 1;
    } catch {
      recordOrderCacheMetric('orderInvalidationErrors');
      recordCacheBackendError();
      await releaseOrderCacheOutbox(lease.orderId, leaseToken, lease.attempts);
      for (const remaining of leases.slice(index + 1)) {
        await releaseOrderCacheOutbox(remaining.orderId, leaseToken, remaining.attempts);
      }
      break;
    }
  }
  recordRuntimeOperation('order-cache/outbox-drain', performance.now() - startedAt);
  recordRequestMeasurement('outbox invalidations', processed);
  return processed;
}

export async function loadOrderActivityLogs(input: {
  id: string;
  code: string;
  refunds: Array<{ id: string }>;
}) {
  return prisma.activityLog.findMany({
    where: {
      OR: [
        { entityType: 'Order', entityId: input.id },
        { entityType: 'Order', entityRef: input.code },
        ...(input.refunds.length ? [{ entityType: 'Refund', entityId: { in: input.refunds.map((refund) => refund.id) } }] : []),
      ],
    },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: 250,
    select: {
      id: true,
      module: true,
      action: true,
      entityType: true,
      entityRef: true,
      reason: true,
      beforeData: true,
      afterData: true,
      actorId: true,
      actorName: true,
      isSystem: true,
      createdAt: true,
    },
  });
}

let orderCacheWorker: ReturnType<typeof setInterval> | null = null;

export function startOrderCacheOutboxWorker(): void {
  if (orderCacheWorker || process.env.NODE_ENV === 'test' || !isCacheEnabled()) return;
  const intervalMs = Number(process.env.ORDER_CACHE_OUTBOX_INTERVAL_MS ?? 5_000);
  const safeInterval = Number.isInteger(intervalMs) && intervalMs >= 1_000 && intervalMs <= 60_000 ? intervalMs : 5_000;
  orderCacheWorker = setInterval(() => {
    void processOrderCacheOutbox(100).catch(() => undefined);
  }, safeInterval);
  orderCacheWorker.unref?.();
}

startOrderCacheOutboxWorker();

export function isValidOrderCachePhone(phone: string): boolean {
  const normalized = normalizePhone(phone);
  return Boolean(normalized && isValidPhone(normalized));
}
