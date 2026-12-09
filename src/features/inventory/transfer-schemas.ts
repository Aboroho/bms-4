import { z } from 'zod';
import { idempotencyKey, optionalText, positiveInt, reasonField } from '@/lib/validation/primitives';

export type TransferInput = {
  fromStoreId: string;
  toStoreId: string;
  note: string | null;
  lines: Array<{ stockItemId: string; quantity: number }>;
  idempotencyKey?: string | null;
};

export type TransferLineInput = TransferInput['lines'][number];

export const transferLineSchema = z.object({
  stockItemId: z.string().min(1, 'Choose an item'),
  quantity: positiveInt,
});

export const createTransferSchema = z
  .object({
    fromStoreId: z.string().min(1, 'Choose the sending store'),
    toStoreId: z.string().min(1, 'Choose the receiving store'),
    note: optionalText(500),
    lines: z.array(transferLineSchema).min(1, 'Add at least one item').max(100, 'Too many lines for one transfer'),
    idempotencyKey,
  })
  .refine((value) => value.fromStoreId !== value.toStoreId, {
    message: 'Choose two different stores',
    path: ['toStoreId'],
  })
  .refine((value) => new Set(value.lines.map((line) => line.stockItemId)).size === value.lines.length, {
    message: 'The same item appears twice — combine the quantities',
    path: ['lines'],
  });

/** Draft transfers are the only editable ones (spec 4.5). */
export const updateTransferSchema = createTransferSchema.and(
  z.object({
    transferId: z.string().min(1),
    expectedVersion: z.coerce.number().int().min(0),
  }),
);

export type UpdateTransferInput = TransferInput & { transferId: string; expectedVersion: number };

export const sendTransferSchema = z.object({
  transferId: z.string().min(1),
  expectedVersion: z.coerce.number().int().min(0),
  sendNote: optionalText(500),
});

export const receiveTransferSchema = z.object({
  transferId: z.string().min(1),
  expectedVersion: z.coerce.number().int().min(0),
  receiveNote: optionalText(500),
  /**
   * Omitted (or cleared) lines mean "receive everything in full"; send them only
   * to record shortfalls. A form that empties this control submits null.
   */
  lines: z
    .array(z.object({ lineId: z.string().min(1), receivedQuantity: z.coerce.number().int().min(0) }))
    .nullish()
    .transform((value) => value ?? undefined),
});

export const cancelTransferSchema = z.object({
  transferId: z.string().min(1),
  expectedVersion: z.coerce.number().int().min(0),
  reason: reasonField,
});
