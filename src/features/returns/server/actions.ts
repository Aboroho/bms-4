'use server';

import { revalidatePath } from 'next/cache';

import {
  cancelExchangeOrderSchema,
  cancelExchangeSchema,
  createExchangeOrderSchema,
  markReturnedSchema,
  receiveExchangeGoodsSchema,
  recordRefundSchema,
} from '@/features/returns/schemas/returns.schema';
import { cancelExchange, cancelExchangeOrder, receiveExchangeGoods } from '@/features/returns/application/commands/exchange-lifecycle';
import { createExchangeOrder } from '@/features/returns/application/workflows/create-exchange';
import { markReturned, recordRefund } from '@/features/returns/application/commands/process-return';
import { resourceStoreAction, storeAction } from '@/lib/action-guard';
import { can } from '@/lib/auth/authorize';
import { prisma } from '@/lib/db';
import type { PermissionKey } from '@/lib/permissions';

/** Stores that own an order, resolved from an order id in the submitted payload. */
async function orderStoresFromOrderId(orderId: unknown): Promise<string | null> {
  if (typeof orderId !== 'string' || orderId.length === 0) return null;
  const order = await prisma.order.findUnique({ where: { id: orderId }, select: { storeId: true } });
  return order?.storeId ?? null;
}

/** Every store touched by an exchange link: original order, replacement order and receipt store. */
async function exchangeLinkStores(exchangeLinkId: unknown): Promise<string[]> {
  if (typeof exchangeLinkId !== 'string' || exchangeLinkId.length === 0) return [];
  const link = await prisma.exchangeLink.findUnique({
    where: { id: exchangeLinkId },
    select: { transitStoreId: true, originalOrder: { select: { storeId: true } }, exchangeOrder: { select: { storeId: true } } },
  });
  if (!link) return [];
  return [link.transitStoreId, link.originalOrder.storeId, link.exchangeOrder?.storeId ?? null].filter((value): value is string => Boolean(value));
}

/** Every store touched by cancelling an exchange replacement order. */
async function exchangeOrderStores(exchangeOrderId: unknown): Promise<string[]> {
  if (typeof exchangeOrderId !== 'string' || exchangeOrderId.length === 0) return [];
  const order = await prisma.order.findUnique({
    where: { id: exchangeOrderId },
    select: { storeId: true, originalOrder: { select: { storeId: true } } },
  });
  if (!order) return [];
  return [order.storeId, order.originalOrder?.storeId ?? null].filter((value): value is string => Boolean(value));
}

/**
 * The granular line-outcome permission a requested target status needs. Used by
 * the action guard so the exact permission is enforced before the command runs.
 */
export function lineOutcomePermission(targetStatus: string | null | undefined): PermissionKey {
  switch (targetStatus) {
    case 'RETURNED': return 'returns.lines.mark_returned';
    case 'DAMAGED': return 'returns.lines.mark_damaged';
    case 'LOST': return 'returns.lines.mark_lost';
    case 'RETURN_PROCESSING': return 'returns.lines.start_processing';
    case 'DELIVERED': return 'orders.lines.mark_delivered';
    default: return 'orders.view';
  }
}

const orderRefresh = (orderId: string) => {
  revalidatePath(`/orders/${orderId}`);
  revalidatePath('/orders');
  revalidatePath('/returns');
  revalidatePath('/overview');
  revalidatePath('/inventory');
};

export const recordRefundAction = storeAction({ permissions: ['refunds.record'], schema: recordRefundSchema, module: 'refunds', action: 'CREATE', entityType: 'Refund' },
  async ({ input, user }) => {
    const result = await recordRefund(user, input, { canOverride: user.isSuperAdmin || can(user, 'refunds.override') });
    orderRefresh(input.orderId);
    return result;
  },
);

/*
 * Creating an exchange is authorised in the original order's own store for the
 * exchange capabilities, and in the replacement store for order creation. The
 * guard resolves the original order's store from the submitted id, so the
 * globally selected store neither grants nor denies it.
 */
export const createExchangeOrderAction = resourceStoreAction({
    permissions: ['exchanges.view', 'exchanges.create'],
    schema: createExchangeOrderSchema,
    module: 'exchanges',
    action: 'CREATE_ORDER',
    entityType: 'Order',
    resourceStoreFromInput: (input: { originalOrderId?: unknown }) => orderStoresFromOrderId(input?.originalOrderId),
  },
  async ({ input, user }) => {
    const result = await createExchangeOrder(user, input);
    orderRefresh(result.originalOrderId);
    revalidatePath(`/orders/${result.orderId}`);
    return result;
  },
);

export const cancelExchangeAction = resourceStoreAction({
    permissions: ['exchanges.view', 'exchanges.cancel', 'orders.cancel'],
    schema: cancelExchangeSchema,
    module: 'exchanges',
    action: 'CANCEL',
    entityType: 'ExchangeLink',
    resourceStoreFromInput: (input: { exchangeLinkId?: unknown }) => exchangeLinkStores(input?.exchangeLinkId),
  },
  async ({ input, user }) => {
    const result = await cancelExchange(user, input.exchangeLinkId, input.reason);
    orderRefresh(result.orderId);
    orderRefresh(result.exchangeOrderId);
    return { id: input.exchangeLinkId, orderId: result.orderId };
  },
);

/**
 * Return receipt and disposition are saved together before this action succeeds.
 * Each requested outcome needs its own permission in the order's store, so a
 * caller who may mark quantities Returned can never write stock off as Damaged
 * or Lost through the same request.
 */
export const markReturnedAction = resourceStoreAction({
    permissions: [],
    schema: markReturnedSchema,
    module: 'returns',
    action: 'RETURN_OUTCOME',
    entityType: 'Order',
    resourceStoreFromInput: (input: { orderId?: unknown }) => orderStoresFromOrderId(input?.orderId),
    permissionsFromInput: (input: { changes?: Array<{ targetStatus?: string }> }) =>
      [...new Set((input?.changes ?? []).map((change) => lineOutcomePermission(change?.targetStatus)))],
  },
  async ({ input, user }) => {
    const result = await markReturned(user, input);
    orderRefresh(result.orderId);
    return result;
  },
);

/** Exchange cancellation releases the replacement reservation and restores every pending original link. */
export const cancelExchangeOrderAction = resourceStoreAction({
    permissions: ['exchanges.view', 'exchanges.cancel', 'orders.cancel'],
    schema: cancelExchangeOrderSchema,
    module: 'exchanges',
    action: 'CANCEL_ORDER',
    entityType: 'Order',
    resourceStoreFromInput: (input: { exchangeOrderId?: unknown }) => exchangeOrderStores(input?.exchangeOrderId),
  },
  async ({ input, user }) => {
    const result = await cancelExchangeOrder(user, input.exchangeOrderId, input.reason);
    orderRefresh(input.exchangeOrderId);
    if (result.originalOrderId) orderRefresh(result.originalOrderId);
    return result;
  },
);

/** Replacement delivery and original-item receipt are tracked independently. */
export const receiveExchangeGoodsAction = resourceStoreAction({
    permissions: ['exchanges.view', 'exchanges.receive'],
    schema: receiveExchangeGoodsSchema,
    module: 'exchanges',
    action: 'RECEIVE_GOODS',
    entityType: 'ExchangeLink',
    resourceStoreFromInput: (input: { exchangeLinkId?: unknown }) => exchangeLinkStores(input?.exchangeLinkId),
  },
  async ({ input, user }) => {
    const result = await receiveExchangeGoods(user, input);
    orderRefresh(result.orderId);
    orderRefresh(result.exchangeOrderId);
    return { orderId: result.orderId, units: result.units };
  },
);
