'use server';

import { revalidatePath } from 'next/cache';
import { guardedAction } from '@/lib/action-guard';
import {
  cancelExchangeOrderSchema,
  cancelExchangeSchema,
  createExchangeOrderSchema,
  createReturnSchema,
  linkExchangeSchema,
  markReturnedSchema,
  receiveExchangeGoodsSchema,
  recordRefundSchema,
} from '@/features/returns/schemas';
import {
  cancelExchange,
  cancelExchangeOrder,
  createExchangeOrder,
  createReturn,
  linkExchange,
  markReturned,
  receiveExchangeGoods,
  recordRefund,
} from '@/features/returns/service';

const orderRefresh = (orderId: string) => {
  revalidatePath(`/orders/${orderId}`);
  revalidatePath('/orders');
  revalidatePath('/returns');
  revalidatePath('/overview');
  revalidatePath('/inventory');
};

export const createReturnAction = guardedAction(
  { permissions: ['returns.manage'], schema: createReturnSchema, module: 'returns', action: 'CREATE', entityType: 'ReturnEntry' },
  async ({ input, user }) => {
    const result = await createReturn(user, input);
    orderRefresh(input.orderId);
    return result;
  },
);

export const recordRefundAction = guardedAction(
  { permissions: ['refunds.record'], schema: recordRefundSchema, module: 'refunds', action: 'CREATE', entityType: 'Refund' },
  async ({ input, user }) => {
    const result = await recordRefund(user, input, { canOverride: user.isAdministrator || user.permissions.has('refunds.override') });
    orderRefresh(input.orderId);
    return result;
  },
);

export const linkExchangeAction = guardedAction(
  { permissions: ['exchanges.manage'], schema: linkExchangeSchema, module: 'exchanges', action: 'LINK', entityType: 'ExchangeLink' },
  async ({ input, user }) => {
    const result = await linkExchange(user, input);
    orderRefresh(input.orderId);
    return result;
  },
);

export const createExchangeOrderAction = guardedAction(
  { permissions: ['exchanges.manage'], schema: createExchangeOrderSchema, module: 'exchanges', action: 'CREATE_ORDER', entityType: 'Order' },
  async ({ input, user }) => {
    const result = await createExchangeOrder(user, input);
    orderRefresh(result.originalOrderId);
    revalidatePath(`/orders/${result.orderId}`);
    return result;
  },
);

export const cancelExchangeAction = guardedAction(
  {
    permissions: ['exchanges.manage'],
    schema: cancelExchangeSchema,
    module: 'exchanges',
    action: 'CANCEL',
    entityType: 'ExchangeLink',
  },
  async ({ input, user }) => {
    await cancelExchange(user, input.exchangeLinkId, input.reason);
    revalidatePath('/returns');
    return { id: input.exchangeLinkId };
  },
);

/** Return receipt and disposition are saved together before this action succeeds. */
export const markReturnedAction = guardedAction(
  { permissions: ['returns.manage'], schema: markReturnedSchema, module: 'returns', action: 'RECEIVE_AND_DISPOSITION', entityType: 'ReturnEntry' },
  async ({ input, user }) => {
    const result = await markReturned(user, input);
    orderRefresh(result.orderId);
    return result;
  },
);

/** Spec 10.4: cancelling the replacement hands the units back to Delivered. */
export const cancelExchangeOrderAction = guardedAction(
  {
    permissions: ['exchanges.manage'],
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
    return result;
  },
);
