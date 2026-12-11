import 'server-only';

import { prisma } from '@/lib/db';
import { DomainError, ForbiddenError, NotFoundError } from '@/lib/errors';
import { canAccessStore, type SessionUser } from '@/lib/auth/session';

export type ExchangeChainTimelineEvent = {
  id: string;
  at: Date;
  kind: 'ORDER_CREATED' | 'EXCHANGE_LINKED' | 'GOODS_RECEIVED' | 'EXCHANGE_CANCELLED' | 'LEGACY_SELECTION';
  originalOrder: { id: string; code: string } | null;
  replacementOrder: { id: string; code: string; internalStatus: string } | null;
  line: { productTitle: string; variantLabel: string | null; sku: string } | null;
  quantity: number | null;
  disposition: string | null;
  status: string | null;
  actorName: string | null;
  reason: string | null;
};

export type ExchangeChainTimeline = {
  currentOrderId: string;
  orders: Array<{ id: string; code: string; internalStatus: string; isExchange: boolean; createdAt: Date }>;
  events: ExchangeChainTimelineEvent[];
};

/**
 * Builds the connected exchange component from persisted exchange links, not
 * from an order's immediate parent/child fields. Iterative traversal preserves
 * branches and lets every order page render the same chain chronology.
 */
export async function getExchangeChainTimeline(orderId: string, user: SessionUser): Promise<ExchangeChainTimeline> {
  const current = await prisma.order.findUnique({ where: { id: orderId }, select: { id: true, storeId: true } });
  if (!current) throw new NotFoundError('Order');
  if (!canAccessStore(user, current.storeId)) throw new ForbiddenError('You do not have access to this order.');

  const orderIds = new Set([orderId]);
  let frontier = [orderId];
  for (let depth = 0; frontier.length > 0 && depth < 100; depth += 1) {
    const adjacent = await prisma.exchangeLink.findMany({
      where: { OR: [{ originalOrderId: { in: frontier } }, { exchangeOrderId: { in: frontier } }] },
      select: { originalOrderId: true, exchangeOrderId: true },
    });
    const next = new Set<string>();
    for (const link of adjacent) {
      if (!orderIds.has(link.originalOrderId)) next.add(link.originalOrderId);
      if (link.exchangeOrderId && !orderIds.has(link.exchangeOrderId)) next.add(link.exchangeOrderId);
    }
    if (orderIds.size + next.size > 1000) throw new DomainError('This exchange chain is too large to display in one timeline.', 'EXCHANGE_CHAIN_TOO_LARGE');
    frontier = [...next];
    for (const id of frontier) orderIds.add(id);
  }
  if (frontier.length > 0) throw new DomainError('This exchange chain is too deep to display safely.', 'EXCHANGE_CHAIN_TOO_DEEP');

  const rows = await prisma.order.findMany({
    where: { id: { in: [...orderIds] } },
    select: { id: true, code: true, internalStatus: true, isExchange: true, storeId: true, createdAt: true },
    orderBy: { createdAt: 'asc' },
  });
  const accessibleOrders = rows.filter((order) => canAccessStore(user, order.storeId));
  const accessibleIds = new Set(accessibleOrders.map((order) => order.id));
  const orderById = new Map(accessibleOrders.map((order) => [order.id, order]));

  const links = await prisma.exchangeLink.findMany({
    where: { originalOrderId: { in: [...accessibleIds] } },
    orderBy: { createdAt: 'asc' },
    select: {
      id: true,
      originalOrderId: true,
      exchangeOrderId: true,
      quantity: true,
      status: true,
      createdAt: true,
      updatedAt: true,
      reversalReason: true,
      originalOrder: { select: { id: true, code: true } },
      originalLine: { select: { productTitle: true, variantLabel: true, sku: true } },
      goodsReceipts: {
        orderBy: { receivedAt: 'asc' },
        select: { id: true, quantity: true, disposition: true, receivedAt: true, receivedByName: true, note: true },
      },
    },
  });

  const events: ExchangeChainTimelineEvent[] = accessibleOrders.map((order) => ({
    id: `order:${order.id}`,
    at: order.createdAt,
    kind: 'ORDER_CREATED',
    originalOrder: null,
    replacementOrder: { id: order.id, code: order.code, internalStatus: order.internalStatus },
    line: null,
    quantity: null,
    disposition: null,
    status: order.internalStatus,
    actorName: null,
    reason: null,
  }));

  for (const link of links) {
    const original = orderById.get(link.originalOrderId);
    const replacement = link.exchangeOrderId ? orderById.get(link.exchangeOrderId) : null;
    // A relationship is visible only when both participating orders are inside
    // the user's store scope. Unlinked legacy selections remain visible on the
    // accessible original order so administrators can retire them safely.
    if (!original || (link.exchangeOrderId && !replacement)) continue;
    const base = {
      originalOrder: { id: original.id, code: original.code },
      replacementOrder: replacement ? { id: replacement.id, code: replacement.code, internalStatus: replacement.internalStatus } : null,
      line: link.originalLine,
      quantity: link.quantity,
      status: link.status,
      disposition: null,
      actorName: null,
    };
    events.push({
      id: `link:${link.id}`,
      at: link.createdAt,
      kind: replacement ? 'EXCHANGE_LINKED' : 'LEGACY_SELECTION',
      ...base,
      reason: replacement ? null : 'Legacy selection has no replacement order.',
    });
    for (const receipt of link.goodsReceipts) {
      events.push({
        id: `receipt:${receipt.id}`,
        at: receipt.receivedAt,
        kind: 'GOODS_RECEIVED',
        ...base,
        quantity: receipt.quantity,
        disposition: receipt.disposition,
        actorName: receipt.receivedByName,
        reason: receipt.note,
      });
    }
    if (link.status === 'CANCELLED') {
      events.push({
        id: `cancel:${link.id}`,
        at: link.updatedAt,
        kind: 'EXCHANGE_CANCELLED',
        ...base,
        reason: link.reversalReason,
      });
    }
  }

  events.sort((left, right) => left.at.getTime() - right.at.getTime() || left.id.localeCompare(right.id));
  return {
    currentOrderId: orderId,
    orders: accessibleOrders.map(({ id, code, internalStatus, isExchange, createdAt }) => ({ id, code, internalStatus, isExchange, createdAt })),
    events,
  };
}
