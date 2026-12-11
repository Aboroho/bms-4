import { z } from 'zod';
import { dateInput, idempotencyKey, nonNegativeInt, optionalMoney, optionalPhoneField, optionalText, reasonField, requiredMoney } from '@/lib/validation/primitives';

/**
 * Purchase lines are entered per variant. A zero quantity is accepted so the
 * form can send the grid as-is; the service drops those rows before saving
 * (spec 5, "Variants with quantity 0 are not saved").
 */
export const purchaseLineSchema = z.object({
  stockItemId: z.string().min(1, 'Choose an item'),
  quantity: nonNegativeInt,
  plannedUnitCost: optionalMoney,
});

export const purchaseSchema = z.object({
  storeId: z.string().min(1, 'Choose the receiving store'),
  purchaseDate: dateInput,
  /** Optional link to the supplier directory; the snapshot below stays authoritative. */
  supplierId: z.string().trim().max(40).nullish(),
  supplierName: optionalText(200),
  supplierContactPerson: optionalText(200),
  supplierPhone: optionalPhoneField,
  supplierEmail: z.union([z.string().trim().email('Enter a valid email'), z.literal('')]).nullish().transform((value) => (value ? value : null)),
  supplierAddress: optionalText(500),
  supplierInvoiceNo: optionalText(100),
  declaredTotal: optionalMoney,
  extraCharge: optionalMoney,
  note: optionalText(1000),
  lines: z
    .array(purchaseLineSchema)
    .max(200, 'Too many lines')
    .refine((lines) => lines.some((line) => line.quantity > 0), { message: 'Add at least one quantity' }),
  idempotencyKey,
});

export const purchaseHeaderSchema = z.object({
  purchaseId: z.string().min(1),
  expectedVersion: z.coerce.number().int().min(0),
  purchaseDate: dateInput,
  supplierId: z.string().trim().max(40).nullish(),
  supplierName: optionalText(200),
  supplierContactPerson: optionalText(200),
  supplierPhone: optionalPhoneField,
  supplierEmail: z.union([z.string().trim().email(), z.literal('')]).nullish().transform((value) => (value ? value : null)),
  supplierAddress: optionalText(500),
  supplierInvoiceNo: optionalText(100),
  declaredTotal: optionalMoney,
  extraCharge: optionalMoney,
  note: optionalText(1000),
});

export type PurchaseHeaderInput = z.infer<typeof purchaseHeaderSchema>;

export const receiveLineSchema = z.object({
  purchaseLineId: z.string().min(1),
  quantity: nonNegativeInt,
  actualUnitCost: requiredMoney,
});

export const receivePurchaseSchema = z.object({
  purchaseId: z.string().min(1),
  receivedAt: dateInput,
  note: optionalText(500),
  lines: z.array(receiveLineSchema).min(1, 'Enter received quantities'),
  overReceiptReason: z.string().trim().max(500).nullish().transform((value) => (value ? value : null)),
  idempotencyKey,
});

export const cancelPurchaseActionSchema = z.object({
  purchaseId: z.string().min(1),
  reason: reasonField,
});

export type PurchaseInput = z.infer<typeof purchaseSchema>;
export type ReceivePurchaseInput = z.infer<typeof receivePurchaseSchema>;
