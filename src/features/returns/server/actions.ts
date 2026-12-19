'use server';

import { revalidatePath } from 'next/cache';
import { guardedAction } from '@/lib/action-guard';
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

const orderRefresh = (orderId: string) => {
  revalidatePath(`/orders/${orderId}`);
  revalidatePath('/orders');
  revalidatePath('/returns');
  revalidatePath('/overview');
  revalidatePath('/inventory');
};

export const recordRefundAction = guardedAction(
  { permissions: ['refunds.record'], schema: recordRefundSchema, module: 'refunds', action: 'CREATE', entityType: 'Refund' },
  async ({ input, user }) => {
    const result = await recordRefund(user, input, { canOverride: user.isAdministrator || user.permissions.has('refunds.override') });
    orderRefresh(input.orderId);
    return result;
  },
);

export const createExchangeOrderAction = guardedAction(
  { permissions: ['orders.create', 'exchanges.manage'], schema: createExchangeOrderSchema, module: 'exchanges', action: 'CREATE_ORDER', entityType: 'Order' },
  async ({ input, user }) => {
    const result = await createExchangeOrder(user, input);
    orderRefresh(result.originalOrderId);
    revalidatePath(`/orders/${result.orderId}`);
    return result;
  },
);

export const cancelExchangeAction = guardedAction(
  {
    permissions: ['exchanges.manage', 'orders.cancel'],
    schema: cancelExchangeSchema,
    module: 'exchanges',
    action: 'CANCEL',
    entityType: 'ExchangeLink',
  },
  async ({ input, user }) => {
    const result = await cancelExchange(user, input.exchangeLinkId, input.reason);
    orderRefresh(result.orderId);
    orderRefresh(result.exchangeOrderId);
    return { id: input.exchangeLinkId, orderId: result.orderId };
  },
);

/** Return receipt and disposition are saved together before this action succeeds. */
export const markReturnedAction = guardedAction(
  { permissions: ['returns.outcome'], schema: markReturnedSchema, module: 'returns', action: 'RETURN_OUTCOME', entityType: 'Order' },
  async ({ input, user }) => {
    const result = await markReturned(user, input);
    orderRefresh(result.orderId);
    return result;
  },
);

/** Exchange cancellation releases the replacement reservation and restores every pending original link. */
export const cancelExchangeOrderAction = guardedAction(
  {
    permissions: ['exchanges.manage', 'orders.cancel'],
    schema: cancelExchangeOrderSchema,
    module: 'exchanges',
    action: 'CANCEL_ORDER',
    entityType: 'Order',
  },
  async ({ input, user }) => {
    const result = await cancelExchangeOrder(user, input.exchangeOrderId, input.reason);
    orderRefresh(input.exchangeOrderId);
    if (result.originalOrderId) orderRefresh(result.originalOrderId);
    return result;
  },
);

/** Replacement delivery and original-item receipt are tracked independently. */
export const receiveExchangeGoodsAction = guardedAction(
  {
    permissions: ['exchanges.manage'],
    schema: receiveExchangeGoodsSchema,
    module: 'exchanges',
    action: 'RECEIVE_GOODS',
    entityType: 'ExchangeLink',
  },
  async ({ input, user }) => {
    const result = await receiveExchangeGoods(user, input);
    orderRefresh(result.orderId);
    orderRefresh(result.exchangeOrderId);
    return { orderId: result.orderId, units: result.units };
  },
);
