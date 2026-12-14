import { z } from 'zod';
import { idempotencyKey, optionalMoney, optionalText, positiveInt, requiredMoney } from '@/lib/validation/primitives';

const reasonKind = z.enum(['CUSTOMER_REJECTED', 'WRONG_SIZE', 'DEFECTIVE', 'WRONG_ITEM', 'COURIER_RETURN', 'OTHER']);
const refundMethod = z.enum(['CASH', 'BKASH', 'NAGAD', 'BANK_TRANSFER', 'OTHER']);
const refundReasonKind = z.enum(['RETURNED_ITEM', 'PRICE_ADJUSTMENT', 'EXCHANGE_SETTLEMENT', 'EXCHANGE_GOODS_NOT_RETURNED', 'OTHER']);

/**
 * An exchange document.
 *
 * A return on its own needs no document — it is a line transition. An exchange
 * does, because it creates a replacement order that has to stay linked to the
 * original, and because the original quantity only stops being "return
 * processing" once the replacement is settled.
 */
const replacementLine = z.object({
  variantId: z.string().min(1),
  quantity: positiveInt,
  unitPrice: requiredMoney,
});

export const createReturnSchema = z
  .object({
    orderId: z.string().min(1),
    lineId: z.string().min(1),
    quantity: positiveInt,
    reason: optionalText(500),
    replacementLines: z.array(replacementLine).min(1, 'Add at least one replacement item'),
    deliveryAddress: optionalText(500),
    deliveryDistrict: optionalText(120),
    deliveryUpazila: optionalText(120),
    deliveryNote: optionalText(500),
    deliveryCharge: optionalMoney,
    idempotencyKey,
  })
  .refine((value) => value.reason || true, { message: 'Reason is optional' });

export const completeExchangeSchema = z.object({
  exchangeId: z.string().min(1),
  note: optionalText(500),
});

export type CreateExchangeDocumentInput = z.infer<typeof createReturnSchema>;
export { createReturnSchema as createExchangeDocumentSchema };

export const cancelExchangeSchema = z.object({
  exchangeId: z.string().min(1),
  reason: z.string().trim().min(5).max(500),
});

