import { z } from 'zod';
import { dateInput, idempotencyKey, nonNegativeInt, optionalMoney, optionalPhoneField, optionalText } from '@/lib/validation/primitives';

/**
 * Purchase documents (policy §10).
 *
 * Purchase lines are entered per variant. A zero quantity is accepted so the
 * form can send the grid as-is; the service drops those rows before saving.
 */
export const purchaseLineSchema = z.object({
  stockItemId: z.string().min(1, 'Choose an item'),
  quantity: nonNegativeInt,
  unitCost: optionalMoney,
});

export const purchaseSchema = z.object({
  storeId: z.string().min(1, 'Choose the store'),
  purchaseDate: dateInput,
  /** Optional link to the vendor (supplier) directory; the snapshot stays authoritative. */
  vendorId: z.string().trim().max(40).nullish(),
  vendorName: optionalText(200),
  vendorContactPerson: optionalText(200),
  vendorPhone: optionalPhoneField,
  vendorEmail: z.union([z.string().trim().email('Enter a valid email'), z.literal('')]).nullish().transform((value) => (value ? value : null)),
  vendorAddress: optionalText(500),
  invoiceNo: optionalText(100),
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
  vendorId: z.string().trim().max(40).nullish(),
  vendorName: optionalText(200),
  vendorContactPerson: optionalText(200),
  vendorPhone: optionalPhoneField,
  vendorEmail: z.union([z.string().trim().email(), z.literal('')]).nullish().transform((value) => (value ? value : null)),
  vendorAddress: optionalText(500),
  invoiceNo: optionalText(100),
  declaredTotal: optionalMoney,
  extraCharge: optionalMoney,
  note: optionalText(1000),
});

export type PurchaseHeaderInput = z.infer<typeof purchaseHeaderSchema>;

/** A receipt is a list of (purchase line, quantity, unit cost) rows. */
export const receiveLineSchema = z.object({
  purchaseLineId: z.string().min(1),
  quantity: nonNegativeInt,
  unitCost: optionalMoney,
});

export const receivePurchaseSchema = z.object({
  purchaseId: z.string().min(1),
  storeId: z.string().min(1, 'Choose the receiving store'),
  receivedAt: dateInput,
  note: optionalText(500),
  lines: z.array(receiveLineSchema).min(1, 'Enter received quantities'),
  overReceiptReason: z.string().trim().max(500).nullish().transform((value) => (value ? value : null)),
  idempotencyKey,
});

export const completePurchaseSchema = z.object({
  purchaseId: z.string().min(1),
  reason: z.string().trim().max(500).nullish().transform((value) => (value ? value : null)),
  idempotencyKey,
});

export type PurchaseInput = z.infer<typeof purchaseSchema>;
export type ReceivePurchaseInput = z.infer<typeof receivePurchaseSchema>;
