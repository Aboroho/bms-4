import { z } from 'zod';
import { nonNegativeInt, positiveInt } from '@/lib/validation/primitives';
import { can } from '@/lib/auth/authorize';

const id = z.string().trim().min(1).max(60);
const expectedVersion = z.number().int().nonnegative();
const idempotencyKey = z.string().min(8).max(120);
const searchText = z.string().trim().max(120).default('');
const pageNumber = z.coerce.number().int().min(1).default(1);
const pageSize = z.coerce.number().int().min(1).max(100).default(20);

/** Rack numbers are canonical positive decimal integers; 007 is not accepted. */
export const rackNumberSchema = z
  .string()
  .trim()
  .regex(/^[1-9]\d*$/, 'Enter a positive whole number without leading zeroes.')
  .transform(Number)
  .refine((value) => Number.isSafeInteger(value) && value <= 2_147_483_647, 'Rack number is too large.');

export const rackManagementSchema = z.discriminatedUnion('operation', [
  z.object({ operation: z.literal('CREATE'), storeId: id, number: rackNumberSchema, idempotencyKey }),
  z.object({ operation: z.literal('RENUMBER'), rackId: id, number: rackNumberSchema, expectedVersion, idempotencyKey }),
  z.object({ operation: z.literal('DELETE'), rackId: id, expectedVersion, idempotencyKey }),
]);

const rackTaskBase = {
  rackId: id,
  stockItemId: id,
  quantity: positiveInt,
  expectedStockVersion: expectedVersion.optional(),
  expectedPendingVersion: expectedVersion,
  idempotencyKey,
};

export const rackInSchema = z.object({ ...rackTaskBase, task: z.literal('IN') });
export const rackOutSchema = z.object({ ...rackTaskBase, expectedStockVersion: expectedVersion, task: z.literal('OUT') });

export const rackOutPlanSchema = z.object({
  storeId: id,
  stockItemId: id,
  expectedPendingVersion: expectedVersion,
  expectedPendingOut: nonNegativeInt,
  rows: z.array(z.object({
    rackId: id,
    quantity: positiveInt,
    expectedRackQuantity: nonNegativeInt,
    expectedStockVersion: expectedVersion,
  })).min(1).max(500),
  idempotencyKey,
}).superRefine((input, context) => {
  const seen = new Set<string>();
  for (const [index, row] of input.rows.entries()) {
    if (seen.has(row.rackId)) context.addIssue({ code: 'custom', path: ['rows', index, 'rackId'], message: 'A rack can appear only once in a pick plan.' });
    seen.add(row.rackId);
  }
  const total = input.rows.reduce((sum, row) => sum + row.quantity, 0);
  if (total > input.expectedPendingOut) context.addIssue({ code: 'custom', path: ['rows'], message: 'The plan exceeds pending rack-out quantity.' });
});

export const rackTransferSchema = z.object({
  storeId: id,
  rackAId: id,
  rackBId: id,
  moves: z.array(z.object({
    stockItemId: id,
    fromRackId: id,
    toRackId: id,
    quantity: positiveInt,
    expectedRackAQuantity: nonNegativeInt,
    expectedRackAVersion: expectedVersion,
    expectedRackBQuantity: nonNegativeInt,
    expectedRackBVersion: expectedVersion,
  })).min(1).max(500),
  idempotencyKey,
}).superRefine((input, context) => {
  if (input.rackAId === input.rackBId) context.addIssue({ code: 'custom', path: ['rackBId'], message: 'Choose two different racks.' });
  const seen = new Set<string>();
  for (const [index, move] of input.moves.entries()) {
    if (seen.has(move.stockItemId)) context.addIssue({ code: 'custom', path: ['moves', index, 'stockItemId'], message: 'Each variant must have one net move.' });
    seen.add(move.stockItemId);
    const forward = move.fromRackId === input.rackAId && move.toRackId === input.rackBId;
    const reverse = move.fromRackId === input.rackBId && move.toRackId === input.rackAId;
    if (!forward && !reverse) context.addIssue({ code: 'custom', path: ['moves', index], message: 'Moves must be between the selected racks.' });
  }
});

export const rackStorePreferenceSchema = z.object({ storeId: id });
export const rackDetailSchema = z.object({ storeId: id, rackId: id });
export const rackVariantDetailSchema = z.object({ storeId: id, stockItemId: id });
export const rackPendingPageSchema = z.object({ storeId: id, task: z.enum(['IN', 'OUT']), q: searchText, page: pageNumber, pageSize });
export const rackListPageSchema = z.object({ storeId: id, q: searchText, page: pageNumber, pageSize });
export const rackPickRequestSchema = z.object({ storeId: id, stockItemId: id, expectedPendingVersion: expectedVersion, expectedPendingOut: nonNegativeInt });
export const rackTransferPageSchema = z.object({ storeId: id, rackAId: id, rackBId: id, q: searchText, page: pageNumber, pageSize });

export type RackManagementInput = z.infer<typeof rackManagementSchema>;
export type RackTaskInInput = z.infer<typeof rackInSchema>;
export type RackTaskOutInput = z.infer<typeof rackOutSchema>;
export type RackOutPlanInput = z.infer<typeof rackOutPlanSchema>;
export type RackTransferInput = z.infer<typeof rackTransferSchema>;
