import { z } from 'zod';
import { dateInput, idempotencyKey, nonNegativeInt, optionalMoney, optionalPhoneField, optionalText, positiveInt } from '@/lib/validation/primitives';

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
  // No line-count cap: a purchase may carry as many valid lines as it needs.
  // Everything else (at least one quantity, duplicate items, quantities) is
  // enforced downstream, unchanged.
  lines: z
    .array(purchaseLineSchema)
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
  quantity: positiveInt.refine((quantity) => quantity <= 100000, 'Quantity is too large'),
  unitCost: optionalMoney.optional(),
});

/**
 * A receipt always lands in the purchase's own store (§3.2), so it carries no
 * store and no over-receipt fields: quantity beyond Pending is extra received,
 * which is its own action.
 */
export const receivePurchaseSchema = z.object({
  purchaseId: z.string().min(1),
  receivedAt: dateInput,
  note: optionalText(500),
  lines: z.array(receiveLineSchema).min(1, 'Enter received quantities'),
  idempotencyKey,
});

/** Extra received: quantity beyond the order, only once nothing is pending (§3.3.2). */
export const extraReceivedSchema = z.object({
  purchaseId: z.string().min(1),
  reason: z.string().trim().min(5, 'Describe the reason (5+ characters)').max(500),
  lines: z
    .array(z.object({ purchaseLineId: z.string().min(1), quantity: z.number().int().min(-100000).max(100000) }))
    .min(1, 'Enter at least one quantity')
    .refine((lines) => lines.some((line) => line.quantity !== 0), { message: 'Enter at least one quantity' }),
  idempotencyKey,
});

/**
 * Line edit (§3.7): ordered quantity, unit cost and notes. `id` is absent for a
 * line being added; the variant of an existing line can never change.
 */
export const purchaseEditSchema = z.object({
  purchaseId: z.string().min(1),
  expectedVersion: z.coerce.number().int().min(0),
  lines: z.array(z.object({
    id: z.string().min(1).nullish().transform((value) => value || null),
    stockItemId: z.string().min(1),
    quantity: nonNegativeInt,
    unitCost: optionalMoney,
  })).refine((lines) => lines.some((line) => line.quantity > 0), { message: 'Add at least one quantity' }),
});

/**
 * The edit form's single save: header fields plus ordered-quantity lines, so
 * the document and its In-air movements commit together (policy §6).
 */
export const purchaseFormEditSchema = z.object({
  purchaseId: z.string().min(1),
  expectedVersion: z.coerce.number().int().min(0),
  header: z.object({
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
  }),
  lines: z.array(z.object({
    id: z.string().min(1).nullish().transform((value) => value || null),
    stockItemId: z.string().min(1),
    quantity: nonNegativeInt,
    unitCost: optionalMoney,
  })).refine((lines) => lines.some((line) => line.quantity > 0), { message: 'Add at least one quantity' }),
});

export type PurchaseFormEditInput = z.infer<typeof purchaseFormEditSchema>;

/** Receipt-specific correction (§3.5): quantity moving back Available → In air. */
export const correctReceiptSchema = z.object({
  purchaseId: z.string().min(1),
  reason: z.string().trim().min(5, 'Describe the reason (5+ characters)').max(500),
  lines: z
    .array(z.object({ receiptLineId: z.string().min(1), quantity: z.number().int().min(1).max(100000) }))
    .min(1, 'Enter at least one quantity'),
  idempotencyKey,
});

/** Item-level edit of a DRAFT receipt. Omitted active lines are soft-deleted;
 * an empty receipt is removed with the separate receipt-delete action. Unit
 * costs follow the purchase-cost rules server-side: a line with a purchase-order
 * cost keeps it regardless of any submitted value, a line without one may carry
 * a cost entered by a cost-visible user. The receiving date and note are
 * editable too; a confirmed receipt is refused by the command. */
export const editPurchaseReceiptSchema = z.object({
  purchaseId: z.string().min(1),
  receiptId: z.string().min(1),
  reason: z.string().trim().min(5, 'Describe the reason (5+ characters)').max(500),
  receivedAt: dateInput.optional(),
  note: optionalText(500).optional(),
  lines: z.array(z.object({
    purchaseLineId: z.string().min(1),
    quantity: positiveInt.refine((quantity) => quantity <= 100000, 'Quantity is too large'),
    unitCost: optionalMoney.optional(),
  })).min(1, 'Keep at least one active item; delete the receipt to remove all items'),
  idempotencyKey,
}).refine((input) => new Set(input.lines.map((line) => line.purchaseLineId)).size === input.lines.length, {
  message: 'A purchase line may appear only once in a receipt',
  path: ['lines'],
});

/** Confirm a draft receipt: posts its movements and received quantities once,
 * immutably. A repeated confirmation is refused before any write. */
export const confirmPurchaseReceiptSchema = z.object({
  purchaseId: z.string().min(1),
  receiptId: z.string().min(1),
  idempotencyKey,
});

export const deletePurchaseReceiptSchema = z.object({
  purchaseId: z.string().min(1),
  receiptId: z.string().min(1),
  reason: z.string().trim().min(5, 'Describe the reason (5+ characters)').max(500),
  idempotencyKey,
});

export const cancelPurchaseSchema = z.object({
  purchaseId: z.string().min(1),
  reason: z.string().trim().min(5, 'Describe the reason (5+ characters)').max(500),
  idempotencyKey,
});

export const completePurchaseSchema = z.object({
  purchaseId: z.string().min(1),
  reason: z.string().trim().max(500).nullish().transform((value) => (value ? value : null)),
  idempotencyKey,
});

export type PurchaseEditInput = z.infer<typeof purchaseEditSchema>;
export type PurchaseInput = z.infer<typeof purchaseSchema>;
export type ReceivePurchaseInput = z.infer<typeof receivePurchaseSchema>;
export type EditPurchaseReceiptInput = z.infer<typeof editPurchaseReceiptSchema>;
export type DeletePurchaseReceiptInput = z.infer<typeof deletePurchaseReceiptSchema>;
export type ConfirmPurchaseReceiptInput = z.infer<typeof confirmPurchaseReceiptSchema>;
