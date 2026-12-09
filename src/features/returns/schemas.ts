import { z } from 'zod';
import { idempotencyKey, nonNegativeInt, optionalMoney, optionalText, positiveInt, requiredMoney } from '@/lib/validation/primitives';

const reasonKind = z.enum(['CUSTOMER_REJECTED', 'WRONG_SIZE', 'DEFECTIVE', 'WRONG_ITEM', 'COURIER_RETURN', 'OTHER']);
const refundMethod = z.enum(['CASH', 'BKASH', 'NAGAD', 'BANK_TRANSFER', 'OTHER']);
const refundReasonKind = z.enum(['RETURNED_ITEM', 'PRICE_ADJUSTMENT', 'EXCHANGE_SETTLEMENT', 'OTHER']);

/** One line going back, with the quantity the customer says is coming back. */
const returnLine = z.object({
  orderLineId: z.string().min(1),
  quantity: positiveInt,
  damagedQuantity: nonNegativeInt.default(0),
});

export const createReturnSchema = z
  .object({
    orderId: z.string().min(1),
    lines: z.array(returnLine).min(1, 'Pick at least one line to return'),
    reasonKind,
    note: optionalText(500),
    receiveNow: z.boolean().default(true),
    idempotencyKey,
  })
  .refine((value) => value.lines.every((line) => line.damagedQuantity <= line.quantity), {
    message: 'Damaged quantity cannot exceed the returned quantity',
    path: ['lines'],
  })
  .refine((value) => new Set(value.lines.map((line) => line.orderLineId)).size === value.lines.length, {
    message: 'The same line appears twice',
    path: ['lines'],
  });

/** Inspection happens per return line: sellable stock back to the shelf, damaged stock aside. */
export const inspectReturnSchema = z.object({
  returnEntryId: z.string().min(1),
  restocked: nonNegativeInt,
  damaged: nonNegativeInt,
  note: optionalText(500),
});

export const recordRefundSchema = z.object({
  orderId: z.string().min(1),
  amount: requiredMoney,
  method: refundMethod,
  reasonKind: refundReasonKind,
  refundDate: z
    .string()
    .trim()
    .max(40)
    .nullish()
    .transform((value) => (value ? value : null)),
  note: optionalText(500),
  orderLineId: z.string().nullish().transform((value) => (value ? value : null)),
  overrideReason: optionalText(500),
  idempotencyKey,
});

export const linkExchangeSchema = z.object({
  orderId: z.string().min(1),
  lines: z
    .array(z.object({ orderLineId: z.string().min(1), quantity: positiveInt }))
    .min(1, 'Pick at least one line to exchange'),
  note: optionalText(500),
  idempotencyKey,
});

export const createExchangeOrderSchema = z.object({
  exchangeLinkId: z.string().min(1),
  stockItemId: z.string().min(1, 'Pick the replacement item'),
  quantity: positiveInt,
  unitPrice: requiredMoney,
  deliveryCharge: requiredMoney,
  amountPaid: optionalMoney,
  idempotencyKey,
});

export type CreateReturnInput = z.infer<typeof createReturnSchema>;
export type InspectReturnInput = z.infer<typeof inspectReturnSchema>;
export type RecordRefundInput = z.infer<typeof recordRefundSchema>;
export type LinkExchangeInput = z.infer<typeof linkExchangeSchema>;
export type CreateExchangeOrderInput = z.infer<typeof createExchangeOrderSchema>;
