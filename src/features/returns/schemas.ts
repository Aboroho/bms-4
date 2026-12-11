import { z } from 'zod';
import { idempotencyKey, optionalMoney, optionalText, positiveInt, requiredMoney } from '@/lib/validation/primitives';

const reasonKind = z.enum(['CUSTOMER_REJECTED', 'WRONG_SIZE', 'DEFECTIVE', 'WRONG_ITEM', 'COURIER_RETURN', 'OTHER']);
const refundMethod = z.enum(['CASH', 'BKASH', 'NAGAD', 'BANK_TRANSFER', 'OTHER']);
const refundReasonKind = z.enum(['RETURNED_ITEM', 'PRICE_ADJUSTMENT', 'EXCHANGE_SETTLEMENT', 'EXCHANGE_GOODS_NOT_RETURNED', 'OTHER']);

/** One line going back, with the quantity the customer says is coming back. */
const returnLine = z.object({
  orderLineId: z.string().min(1),
  quantity: positiveInt,
});

export const createReturnSchema = z
  .object({
    orderId: z.string().min(1),
    lines: z.array(returnLine).min(1, 'Pick at least one line to return'),
    reasonKind,
    note: optionalText(500),
    idempotencyKey,
  })
  .refine((value) => new Set(value.lines.map((line) => line.orderLineId)).size === value.lines.length, {
    message: 'The same line appears twice',
    path: ['lines'],
  })
  // Spec 9.1: "Other" is not an explanation, so the note carries the reason.
  .refine((value) => value.reasonKind !== 'OTHER' || Boolean(value.note?.trim()), {
    message: 'Explain the reason when you choose Other',
    path: ['note'],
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

/** Receive expected return quantities and commit their stock disposition together. */
export const markReturnedSchema = z
  .object({
    storeId: z.string().min(1, 'Choose a return store'),
    receipts: z.array(z.object({
      returnEntryId: z.string().min(1),
      quantity: positiveInt,
      disposition: z.enum(['RESTOCKED', 'DAMAGED']),
    })).min(1, 'Pick at least one expected return'),
    note: optionalText(500),
    receivedDate: z
      .string()
      .trim()
      .max(40)
      .nullish()
      .transform((value) => (value ? value : null)),
    idempotencyKey,
  })
  .refine((value) => new Set(value.receipts.map((receipt) => receipt.returnEntryId)).size === value.receipts.length, {
    message: 'The same return appears twice',
    path: ['receipts'],
  });

export const linkExchangeSchema = z
  .object({
    orderId: z.string().min(1),
    lines: z
      .array(z.object({ orderLineId: z.string().min(1), quantity: positiveInt }))
      .min(1, 'Pick at least one line to exchange'),
    note: optionalText(500),
    idempotencyKey,
  })
  .refine((value) => new Set(value.lines.map((line) => line.orderLineId)).size === value.lines.length, {
    message: 'The same line appears twice',
    path: ['lines'],
  });

/**
 * The exchange order is a normal order (spec 10.2): the form carries everything
 * the standard create form does, plus the links it discharges.
 */
export const createExchangeOrderSchema = z.object({
  linkIds: z.array(z.string().min(1)).min(1, 'Select the items being exchanged'),
  storeId: z.string().min(1, 'Choose a store'),
  channel: z.enum(['FACEBOOK', 'IN_STORE', 'OTHER']),
  orderDate: z.string().trim().max(40).optional(),
  customerId: z.string().nullish().transform((value) => (value ? value : null)),
  customerName: z.string().trim().min(2, 'Enter the customer name').max(150),
  customerPhone: z.string().trim().min(1, 'Enter the customer phone'),
  customerAltPhone: optionalText(30),
  saveCustomer: z.boolean().default(false),
  deliveryAddress: z.string().trim().min(3, 'Enter the delivery address').max(500),
  deliveryDistrict: z.string().trim().min(2, 'Enter the district').max(100),
  deliveryUpazila: optionalText(100),
  deliveryNote: optionalText(500),
  internalNote: optionalText(1000),
  courierNote: optionalText(500),
  lines: z
    .array(
      z.object({
        stockItemId: z.string().min(1),
        quantity: positiveInt,
        unitPrice: requiredMoney,
        discountType: z.enum(['FIXED', 'PERCENT']).nullish().transform((value) => value ?? null),
        discountValue: optionalMoney,
      }),
    )
    .min(1, 'Add at least one item'),
  deliveryCharge: requiredMoney,
  orderDiscountType: z.enum(['FIXED', 'PERCENT']).nullish().transform((value) => value ?? null),
  orderDiscountValue: optionalMoney,
  amountPaid: optionalMoney,
  idempotencyKey,
});

export type CreateReturnInput = z.infer<typeof createReturnSchema>;
export type RecordRefundInput = z.infer<typeof recordRefundSchema>;
export type LinkExchangeInput = z.infer<typeof linkExchangeSchema>;
export type CreateExchangeOrderInput = z.infer<typeof createExchangeOrderSchema>;
export type MarkReturnedInput = z.infer<typeof markReturnedSchema>;
export type ReceiveExchangeGoodsInput = z.infer<typeof receiveExchangeGoodsSchema>;

export const cancelExchangeSchema = z.object({
  exchangeLinkId: z.string().min(1),
  reason: z.string().trim().min(5).max(500),
});

export const cancelExchangeOrderSchema = z.object({
  exchangeOrderId: z.string().min(1),
  reason: z.string().trim().min(5).max(500),
});

/** Receive expected exchange-original quantities and their stock disposition together (10.3). */
export const receiveExchangeGoodsSchema = z
  .object({
    storeId: z.string().min(1, 'Choose a return store'),
    receipts: z.array(z.object({
      exchangeLinkId: z.string().min(1),
      quantity: positiveInt,
      disposition: z.enum(['RESTOCKED', 'DAMAGED']),
    })).min(1, 'Pick at least one exchange line'),
    note: optionalText(500),
    receivedDate: z
      .string()
      .trim()
      .max(40)
      .nullish()
      .transform((value) => (value ? value : null)),
    idempotencyKey,
  })
  .refine((value) => new Set(value.receipts.map((receipt) => receipt.exchangeLinkId)).size === value.receipts.length, {
    message: 'The same exchange line appears twice',
    path: ['receipts'],
  });
