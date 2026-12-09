'use server';

import { revalidatePath } from 'next/cache';
import { guardedAction } from '@/lib/action-guard';
import {
  cancelExchangeOrderSchema,
  cancelExchangeSchema,
  createExchangeOrderSchema,
  createReturnSchema,
  inspectLinesSchema,
  inspectReturnSchema,
  linkExchangeSchema,
  markReturnedSchema,
  receiveExchangeGoodsSchema,
  receiveReturnSchema,
  recordRefundSchema,
  splitLineSchema,
} from '@/features/returns/schemas';
import {
  cancelExchange,
  cancelExchangeOrder,
  createExchangeOrder,
  createReturn,
  inspectReturn,
  inspectReturnLines,
  splitLineForReturn,
  linkExchange,
  markReturned,
  receiveExchangeGoods,
  receiveReturn,
  recordRefund,
} from '@/features/returns/service';

const orderRefresh = (orderId: string) => {
  revalidatePath(`/orders/${orderId}`);
  revalidatePath('/orders');
  revalidatePath('/returns');
  revalidatePath('/overview');
};

export const createReturnAction = guardedAction(
  { permissions: ['returns.manage'], schema: createReturnSchema, module: 'returns', action: 'CREATE', entityType: 'ReturnEntry' },
  async ({ input, user }) => {
    const result = await createReturn(user, input);
    orderRefresh(input.orderId);
    return result;
  },
);

export const receiveReturnAction = guardedAction(
  { permissions: ['returns.manage'], schema: receiveReturnSchema, module: 'returns', action: 'RECEIVE', entityType: 'ReturnEntry' },
  async ({ input, user }) => {
    await receiveReturn(user, input.returnEntryId);
    revalidatePath('/returns');
    return { id: input.returnEntryId };
  },
);

export const inspectReturnAction = guardedAction(
  { permissions: ['returns.inspect'], schema: inspectReturnSchema, module: 'returns', action: 'INSPECT', entityType: 'ReturnEntry' },
  async ({ input, user }) => {
    const result = await inspectReturn(user, input);
    revalidatePath('/returns');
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
    revalidatePath('/returns');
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

/** Spec 9.3: the parcel is physically back; move it to Pending Inspection. */
export const markReturnedAction = guardedAction(
  { permissions: ['returns.manage'], schema: markReturnedSchema, module: 'returns', action: 'MARK_RETURNED', entityType: 'ReturnEntry' },
  async ({ input, user }) => {
    const result = await markReturned(user, input);
    revalidatePath('/returns');
    revalidatePath('/orders');
    return result;
  },
);

/** Spec 9.4: close one returned line with its restocked/damaged split. */
export const inspectReturnLinesAction = guardedAction(
  { permissions: ['returns.inspect'], schema: inspectLinesSchema, module: 'returns', action: 'INSPECT', entityType: 'OrderLine' },
  async ({ input, user }) => {
    const result = await inspectReturnLines(user, input);
    orderRefresh(input.orderId);
    return result;
  },
);

/** Spec 9.2: split a line before a partial return or exchange so one line = one status. */
export const splitLineForReturnAction = guardedAction(
  {
    permissions: ['returns.manage'],
    schema: splitLineSchema,
    module: 'returns',
    action: 'SPLIT_LINE',
    entityType: 'OrderLine',
  },
  async ({ input, user }) => {
    const result = await splitLineForReturn(user, input);
    orderRefresh(input.orderId);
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
    return result;
  },
);

/** Spec 10.3: the original goods came back for an exchange. */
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
    revalidatePath('/returns');
    revalidatePath('/orders');
    return result;
  },
);
