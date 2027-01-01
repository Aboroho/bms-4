import 'server-only';
import type { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import { ForbiddenError, NotFoundError } from '@/lib/errors';
import { money, sum } from '@/lib/money';

import { LINE_STATUS_LABELS } from '@/features/orders/shared';
import { REFUNDABLE_ORDER_STATUSES, RETURN_HOME_STATUSES } from '../commands/process-return';
import { canInStore, hasStoreAccess } from '@/lib/auth/authorize';
import { assignedStoreIds } from '@/lib/auth/session';
import { type SessionUser } from '@/lib/auth/session';

/**
 * The order projection the return/exchange context is computed from. Extracted
 * as a named constant so the order-detail page can assemble the SAME context
 * from its already-loaded order aggregate (see `buildReturnContext`) instead
 * of issuing this read a second time for every order page load.
 */
const RETURN_CONTEXT_SELECT = {
      id: true,
      code: true,
      storeId: true,
      status: true,
      collectable: { select: { amount: true } },
      collections: { select: { amount: true } },
      lines: {
        orderBy: { position: 'asc' },
        select: {
          id: true,
          productTitle: true,
          variantLabel: true,
          sku: true,
          quantity: true,
          unitPrice: true,
          lineTotal: true,
          status: true,
          returnedQuantity: true,
          exchangedQuantity: true,
          stockItemId: true,
          position: true,
          sourceOrderLineId: true,
          splitFromPosition: true,
          transitStoreId: true,
          metadata: true,
        },
      },
      returnEntries: {
        orderBy: { createdAt: 'desc' },
        select: {
          id: true,
          code: true,
          orderLineId: true,
          quantity: true,
          reasonKind: true,
          status: true,
          transitStoreId: true,
          note: true,
          createdAt: true,
          actorName: true,
        },
      },
      refunds: { orderBy: { createdAt: 'desc' }, select: { id: true, code: true, amount: true, method: true, reasonKind: true, isOverride: true, refundDate: true, note: true, actorName: true } },
      exchangeLinks: {
        select: {
          id: true,
          quantity: true,
          status: true,
          originalLineId: true,
          exchangeOrderId: true,
          transitStoreId: true,
          acceptedAt: true,
          acceptedByName: true,
          actorName: true,
          originalLine: {
            select: {
              id: true,
              productTitle: true,
              variantLabel: true,
              sku: true,
              position: true,
              status: true,
              // Historical snapshot for the exchange relationship section:
              // image, effective selling price and the line's own status.
              imageUrl: true,
              quantity: true,
              unitPrice: true,
              lineTotal: true,
            },
          },
          exchangeOrder: {
            select: {
              id: true,
              code: true,
              status: true,
              storeId: true,
              collectable: { select: { amount: true } },
              orderDate: true,
              // The replacement items and what they were sold for. Only these
              // pricing fields are read: the exchange item's own sold price, never
              // the returned item's price or either item's cost.
              lines: {
                orderBy: { position: 'asc' },
                select: { id: true, sku: true, productTitle: true, variantLabel: true, imageUrl: true, quantity: true, status: true, unitPrice: true, lineTotal: true },
              },
            },
          },
        },
      },
      exchangeOrders: {
        select: {
          id: true,
          code: true,
          status: true,
          collectable: { select: { amount: true } },
          orderDate: true,
          lines: {
            orderBy: { position: 'asc' },
            select: { id: true, sku: true, productTitle: true, variantLabel: true, imageUrl: true, quantity: true, status: true, unitPrice: true, lineTotal: true },
          },
        },
      },
      originalOrder: { select: { id: true, code: true, status: true } },
      exchangeLinksAsNew: {
        select: {
          id: true,
          quantity: true,
          status: true,
          transitStoreId: true,
          acceptedAt: true,
          acceptedByName: true,
          originalOrder: { select: { id: true, code: true, status: true } },
          originalLine: {
            select: {
              id: true,
              productTitle: true,
              variantLabel: true,
              sku: true,
              position: true,
              status: true,
              imageUrl: true,
              quantity: true,
              unitPrice: true,
              lineTotal: true,
            },
          },
        },
      },
} satisfies Prisma.OrderSelect;

export type ReturnContextOrder = Prisma.OrderGetPayload<{ select: typeof RETURN_CONTEXT_SELECT }>;

export async function getReturnContext(orderId: string, user: SessionUser) {
  const order = await prisma.order.findUnique({
    where: { id: orderId },
    select: RETURN_CONTEXT_SELECT,
  });
  if (!order) throw new NotFoundError('Order');
  if (!hasStoreAccess(user, order.storeId)) throw new ForbiddenError('You do not have access to that order.');
  return buildReturnContext(order, user);
}

/**
 * Assemble the return/exchange context from an order already loaded with
 * `RETURN_CONTEXT_SELECT` (or with a superset projection that carries every
 * field the select reads).
 *
 * This is exactly the computation `getReturnContext` performs after its read —
 * the `exchanges.view` stripping, the paid/refunded/refundable money, the
 * per-line returnable quantities and the capability flags — factored out so a
 * caller that already holds the order (the order-detail page, whose aggregate
 * is a superset) does not pay for a second, overlapping order read. The
 * permission checks live here, not in the caller, so they cannot be skipped.
 */
export function buildReturnContext(order: ReturnContextOrder, user: SessionUser) {
  /*
   * Exchange history, relationships and pending exchange receipts are a read
   * capability of their own. Without `exchanges.view` in the order's own store
   * they are stripped from the context entirely rather than merely hidden by the
   * UI, so an API caller cannot read them either.
   */
  const canViewExchanges = canInStore(user, order.storeId, 'exchanges.view');
  if (!canViewExchanges) {
    order.exchangeLinks = [];
    order.exchangeLinksAsNew = [];
  }

  // Money actually received and the refund records themselves are authoritative.
  const paid = money(sum(order.collections.map((collection) => collection.amount)));
  const refunded = money(sum(order.refunds.map((refund) => refund.amount)));
  const refundable = money(paid.minus(refunded));
  const units = order.lines.map((line) => ({
    ...line,
    returnable: Math.max(0, line.quantity - line.returnedQuantity - line.exchangedQuantity),
  }));
  const openReturns = order.returnEntries.filter((entry) => entry.status === 'RETURN_PROCESSING').length;
  const inTransit = order.lines.reduce((total, line) => total + (line.status === 'RETURN_PROCESSING' || line.status === 'EXCHANGE_PROCESSING' ? line.quantity : 0), 0);

  return {
    order,
    lines: units,
    refundable,
    paid,
    openReturns,
    inTransit,
    canStartReturn:
      RETURN_HOME_STATUSES.includes(order.status) &&
      units.some((line) => line.returnable > 0) &&
      canInStore(user, order.storeId, 'returns.lines.start_processing'),
    canRefund: REFUNDABLE_ORDER_STATUSES.includes(order.status) && canInStore(user, order.storeId, 'refunds.record'),
    // The order header can be a mixed summary such as PD_PROCESSING while
    // independently Delivered quantities remain available for exchange. Starting
    // one needs exchange creation (with exchange visibility) and order creation —
    // never exchange cancellation or goods receipt.
    canExchange:
      canViewExchanges &&
      canInStore(user, order.storeId, 'exchanges.create') &&
      canInStore(user, order.storeId, 'orders.create') &&
      units.some((line) => line.status === 'DELIVERED' && line.returnable > 0),
    canViewExchanges,
  };
}

/**
 * What the create-order form needs to open prefilled for an exchange (§9.2).
 * Browser state only: nothing is persisted until the replacement is submitted.
 */
/**
 * The store that owns the original order of a would-be exchange — the basis
 * the whole exchange flow authorizes against (draft read, replacement
 * creation). `null` when the id does not name an existing order.
 */
export async function getExchangeOriginalStoreId(originalOrderId: string): Promise<string | null> {
  if (!originalOrderId) return null;
  const order = await prisma.order.findUnique({ where: { id: originalOrderId }, select: { storeId: true } });
  return order?.storeId ?? null;
}

export async function getExchangeDraft(
  user: SessionUser,
  originalOrderId: string,
  selections: Array<{ orderLineId: string; quantity: number }>,
) {
  if (selections.length === 0 || new Set(selections.map((selection) => selection.orderLineId)).size !== selections.length) return null;
  const order = await prisma.order.findUnique({
    where: { id: originalOrderId },
    select: {
      id: true,
      code: true,
      storeId: true,
      channel: true,
      customerId: true,
      customerName: true,
      customerPhone: true,
      customerAltPhone: true,
      deliveryAddress: true,
      deliveryDistrict: true,
      deliveryUpazila: true,
      deliveryNote: true,
      lines: {
        where: { id: { in: selections.map((selection) => selection.orderLineId) } },
        select: { id: true, stockItemId: true, quantity: true, status: true, returnedQuantity: true, exchangedQuantity: true, productTitle: true, variantLabel: true, sku: true },
      },
    },
  });
  if (!order) throw new NotFoundError('Order');
  if (!hasStoreAccess(user, order.storeId)) throw new ForbiddenError('You do not have access to the original order.');
  // Reading the exchange draft is part of the exchange creation workflow: it
  // needs exchange visibility and exchange creation in the original order's own
  // store, not merely access to the store that happens to be selected.
  if (!canInStore(user, order.storeId, 'exchanges.view') || !canInStore(user, order.storeId, 'exchanges.create')) {
    throw new ForbiddenError('You need the View exchanges and Create exchanges permissions for the original order’s store.');
  }
  if (order.lines.length !== selections.length) return null;

  const lines = selections.map((selection) => {
    const line = order.lines.find((candidate) => candidate.id === selection.orderLineId);
    if (!line || line.status !== 'DELIVERED') return null;
    const available = line.quantity - line.returnedQuantity - line.exchangedQuantity;
    if (!Number.isInteger(selection.quantity) || selection.quantity <= 0 || selection.quantity > available) return null;
    return { ...selection, line };
  });
  if (lines.some((line) => line === null)) return null;

  return {
    originalOrder: { id: order.id, code: order.code },
    storeId: order.storeId,
    channel: order.channel,
    customer: {
      id: order.customerId,
      name: order.customerName,
      phone: order.customerPhone ?? '',
      altPhone: order.customerAltPhone ?? '',
      address: order.deliveryAddress ?? '',
      district: order.deliveryDistrict ?? '',
      upazila: order.deliveryUpazila ?? '',
      note: order.deliveryNote ?? '',
    },
    selections: lines.map((selected) => ({
      orderLineId: selected!.orderLineId,
      quantity: selected!.quantity,
      productTitle: selected!.line.productTitle,
      variantLabel: selected!.line.variantLabel,
      sku: selected!.line.sku,
    })),
  };
}

export type ReturnContext = Awaited<ReturnType<typeof getReturnContext>>;

/** The returns-and-exchanges tab plus the related-orders view (§9). */
export function returnsAndExchanges(context: ReturnContext) {
  const lineById = new Map(context.lines.map((line) => [line.id, line]));
  const returns = context.order.returnEntries.map((entry) => {
    const line = lineById.get(entry.orderLineId);
    return {
      ...entry,
      expected: entry.quantity,
      received: entry.status === 'RETURN_PROCESSING' ? 0 : entry.quantity,
      outstanding: entry.status === 'RETURN_PROCESSING' ? entry.quantity : 0,
      dispositionOutstanding: 0,
      productTitle: line?.productTitle ?? 'item',
      variantLabel: line?.variantLabel ?? null,
      sku: line?.sku ?? '',
      outcome: entry.status === 'RETURN_PROCESSING' ? 'In transit' : LINE_STATUS_LABELS[entry.status as keyof typeof LINE_STATUS_LABELS] ?? entry.status,
    };
  });

  const exchanges = context.order.exchangeLinks.map((link) => ({
    ...link,
    goodsReceivedQuantity: link.status === 'EXCHANGED' ? link.quantity : 0,
    goodsOutstandingQuantity: link.status === 'EXCHANGED' ? 0 : link.quantity,
    originalLine: link.originalLine,
  }));

  return { returns, exchanges };
}

/** The original order as seen from an exchange order, including covered quantities. */
export function exchangeCoverage(context: ReturnContext) {
  const links = context.order.exchangeLinksAsNew;
  if (links.length === 0) return null;
  return {
    originalOrder: links[0]!.originalOrder,
    lines: links.map((link) => ({ ...link, originalLine: link.originalLine })),
    units: links.reduce((total, link) => total + link.quantity, 0),
  };
}

/** Compact list for the returns index page. */
export async function listReturns(user: SessionUser, params: { status?: string; q?: string } = {}) {
  const conditions: Prisma.ReturnEntryWhereInput[] = [];
  if (!user.isSuperAdmin) {
    conditions.push({ order: { is: { storeId: { in: assignedStoreIds(user).length ? assignedStoreIds(user) : ['__none__'] } } } });
  }
  if (params.status && params.status !== 'ALL') conditions.push({ status: params.status });
  if (params.q) conditions.push({ OR: [{ code: { contains: params.q, mode: 'insensitive' } }, { order: { is: { code: { contains: params.q, mode: 'insensitive' } } } }] });
  const where: Prisma.ReturnEntryWhereInput = conditions.length > 0 ? { AND: conditions } : {};
  return prisma.returnEntry.findMany({
    where,
    orderBy: { createdAt: 'desc' },
    take: 100,
    select: {
      id: true,
      code: true,
      quantity: true,
      reasonKind: true,
      status: true,
      transitStoreId: true,
      createdAt: true,
      order: { select: { id: true, code: true, customerName: true } },
      orderLine: { select: { productTitle: true, variantLabel: true, sku: true, status: true } },
    },
  });
}
