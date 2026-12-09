'use server';

import { revalidatePath } from 'next/cache';
import { guardedAction } from '@/lib/action-guard';
import {
  createExchangeOrderSchema,
  createReturnSchema,
  inspectReturnSchema,
  linkExchangeSchema,
  recordRefundSchema,
} from '@/features/returns/schemas';
import {
  cancelExchange,
  createExchangeOrder,
  createReturn,
  inspectReturn,
  linkExchange,
  receiveReturn,
  recordRefund,
} from '@/features/returns/service';
import { z } from 'zod';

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
  { permissions: ['returns.manage'], schema: z.object({ returnEntryId: z.string().min(1) }), module: 'returns', action: 'RECEIVE', entityType: 'ReturnEntry' },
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
    schema: z.object({ exchangeLinkId: z.string().min(1), reason: z.string().trim().min(5).max(500) }),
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
