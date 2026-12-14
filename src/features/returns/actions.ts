'use server';

import { revalidatePath } from 'next/cache';
import { guardedAction } from '@/lib/action-guard';
import { completeExchangeSchema, createReturnSchema, cancelExchangeSchema } from '@/features/returns/schemas';
import { cancelExchange, completeExchange, createExchange } from '@/features/returns/exchange-service';

/*
 * Returns and exchanges.
 *
 * There is no separate return-request workflow (policy §9): a return is a line
 * moving to Return processing through the order transition service, and the
 * dispositions (Returned / Damaged / Lost) are further line transitions.
 *
 * An *exchange* is the one case that needs its own document, because it creates
 * a replacement order that must be linked back to the original. That is what
 * this module writes.
 */

const refresh = (orderId: string) => {
  revalidatePath(`/orders/${orderId}`);
  revalidatePath('/orders');
  revalidatePath('/returns');
  revalidatePath('/overview');
  revalidatePath('/inventory');
};

export const createExchangeAction = guardedAction(
  { permissions: ['exchanges.create'], schema: createReturnSchema, module: 'exchanges', action: 'CREATE', entityType: 'OrderExchange' },
  async ({ input, user }) => {
    const result = await createExchange(user, {
      originalOrderId: input.orderId,
      originalLineId: input.lineId,
      quantity: input.quantity,
      reason: input.reason ?? null,
      replacementLines: input.replacementLines,
      deliveryAddress: input.deliveryAddress ?? null,
      deliveryDistrict: input.deliveryDistrict ?? null,
      deliveryUpazila: input.deliveryUpazila ?? null,
      deliveryNote: input.deliveryNote ?? null,
      deliveryCharge: input.deliveryCharge ?? '0',
      idempotencyKey: input.idempotencyKey,
    });
    refresh(input.orderId);
    revalidatePath(`/orders/${result.replacementOrderId}`);
    return result;
  },
);

/** Completing an exchange is what makes the replacement order real. */
export const completeExchangeAction = guardedAction(
  { permissions: ['exchanges.complete'], schema: completeExchangeSchema, module: 'exchanges', action: 'COMPLETE', entityType: 'OrderExchange' },
  async ({ input, user }) => {
    await completeExchange(user, { exchangeId: input.exchangeId, note: input.note ?? null });
    revalidatePath('/returns');
    revalidatePath('/orders');
    return { id: input.exchangeId };
  },
);

/**
 * Cancelling an exchange returns the original line to Delivered.
 *
 * The service does that through the transition service, so the stock movement is
 * recorded rather than unmade.
 */
export const cancelExchangeAction = guardedAction(
  { permissions: ['exchanges.cancel'], schema: cancelExchangeSchema, module: 'exchanges', action: 'CANCEL', entityType: 'OrderExchange' },
  async ({ input, user }) => {
    await cancelExchange(user, { exchangeId: input.exchangeId, reason: input.reason });
    revalidatePath('/returns');
    revalidatePath('/orders');
    return { id: input.exchangeId };
  },
);
