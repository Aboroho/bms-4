import { z } from 'zod';
import { dateInput, idempotencyKey, nonNegativeInt, optionalMoney, optionalPhoneField, optionalText, reasonField, requiredMoney } from '@/lib/validation/primitives';

/**
 * Purchase lines are entered per variant. A zero quantity is accepted so the
 * form can send the grid as-is; the service drops those rows before saving
 * (spec 5, "Variants with quantity 0 are not saved").
 */
export const purchaseLineSchema = z.object({
  variantId: z.string().min(1, 'Choose an item'),
  quantity: nonNegativeInt,
  unitCost: optionalMoney,
});

export const purchaseSchema = z.object({
  purchaseDate: dateInput,
  /** Optional link to the vendor directory; the free-text name stays authoritative. */
  vendorId: z.string().trim().max(40).nullish(),
  vendorName: z.string().trim().min(1, 'Name the supplier').max(200),
  /* The purchase form still labels this party "supplier"; accept both keys. */
  supplierId: z.string().trim().max(40).nullish(),
  supplierName: optionalText(200),
  /** Typed once when a supplier is not in the directory yet; stored on the vendor. */
  vendorContactPerson: optionalText(200),
  vendorPhone: optionalPhoneField,
  vendorEmail: z.union([z.string().trim().email('Enter a valid email'), z.literal('')]).nullish().transform((value) => (value ? value : null)),
  vendorAddress: optionalText(500),
  invoiceNo: optionalText(100),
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
  storeId: z.string().min(1, 'Choose the receiving store'),
  receivedAt: dateInput,
  note: optionalText(500),
  lines: z.array(receiveLineSchema).min(1, 'Enter received quantities'),
  overReceiptReason: z.string().trim().max(500).nullish().transform((value) => (value ? value : null)),
  idempotencyKey,
});

export const completePurchaseSchema = z.object({
  purchaseId: z.string().min(1),
  reason: optionalText(500),
});

export type PurchaseInput = z.infer<typeof purchaseSchema>;
export type ReceivePurchaseInput = z.infer<typeof receivePurchaseSchema>;
