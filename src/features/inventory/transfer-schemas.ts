import { z } from 'zod';
import { idempotencyKey, optionalText, positiveInt, reasonField } from '@/lib/validation/primitives';

export type TransferInput = {
  fromStoreId: string;
  toStoreId: string;
  transferDate?: string | null;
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
    transferDate: z.string().trim().max(10).nullish(),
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

export const reverseTransferSchema = z.object({
  transferId: z.string().min(1),
  reason: reasonField,
});
