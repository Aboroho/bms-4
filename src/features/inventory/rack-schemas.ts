import { z } from 'zod';
import { nonNegativeInt, positiveInt } from '@/lib/validation/primitives';

const id = z.string().trim().min(1);
const expectedVersion = z.number().int().nonnegative();
const idempotencyKey = z.string().min(8).max(120);

/** Rack numbers are canonical positive decimal integers; 007 is not accepted. */
export const rackNumberSchema = z
  .string()
  .trim()
  .regex(/^[1-9]\d*$/, 'Enter a positive whole number without leading zeroes.')
  .transform(Number)
  .refine((value) => Number.isSafeInteger(value) && value <= 2_147_483_647, 'Rack number is too large.');

export const rackMutationSchema = z.discriminatedUnion('operation', [
  z.object({
    operation: z.literal('CREATE'),
    storeId: id,
    number: rackNumberSchema,
    idempotencyKey,
  }),
  z.object({
    operation: z.literal('RENUMBER'),
    rackId: id,
    number: rackNumberSchema,
    expectedVersion,
    idempotencyKey,
  }),
  z.object({
    operation: z.literal('DELETE'),
    rackId: id,
    expectedVersion,
    idempotencyKey,
  }),
  z.object({
    operation: z.literal('SET_STOCK'),
    rackId: id,
    stockItemId: id,
    quantity: nonNegativeInt,
    expectedVersion,
    idempotencyKey,
  }),
  z.object({
    operation: z.literal('APPLY_TASK'),
    rackId: id,
    stockItemId: id,
    task: z.enum(['IN', 'OUT']),
    quantity: positiveInt,
    expectedStockVersion: expectedVersion,
    expectedPendingVersion: expectedVersion,
    idempotencyKey,
  }),
]);

export type RackMutationInput = z.infer<typeof rackMutationSchema>;
