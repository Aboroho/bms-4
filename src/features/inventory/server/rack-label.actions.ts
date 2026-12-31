'use server';

import { z } from 'zod';

import { ok, toActionResult, ValidationError, type ActionResult } from '@/lib/errors';
import { requireStorePermissionAnywhere } from '@/lib/auth/authorize';
import {
  listAllRackLabelRacks,
  listRackLabelStores,
  searchRackLabelRacks,
} from '@/features/inventory/application/queries/rack-labels';

/**
 * Rack label actions: read-only, database-wide rack search for label printing.
 *
 * These are deliberately plain actions rather than `storeAction` guards: a
 * `storeAction` checks a STORE permission against the active store, which is
 * the wrong scope for a search that spans every store the user is assigned to.
 * `requireStorePermissionAnywhere` requires `inventory.racks.view` in at least
 * one store, and the queries then narrow every result to exactly the stores
 * the session grants — a store the user cannot see is absent from the
 * response, not merely zeroed.
 */

const rackLabelSearchSchema = z.object({
  q: z.string().trim().max(20).default(''),
  storeId: z.string().trim().max(191).optional(),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
});

const rackLabelSelectAllSchema = z.object({
  q: z.string().trim().max(20).default(''),
  storeId: z.string().trim().max(191).optional(),
});

export type RackLabelSearchResult = Awaited<ReturnType<typeof searchRackLabelRacks>>;
export type RackLabelSelectAllResult = Awaited<ReturnType<typeof listAllRackLabelRacks>>;
export type RackLabelStore = Awaited<ReturnType<typeof listRackLabelStores>>[number];

export async function searchRackLabelRacksAction(input: unknown): Promise<ActionResult<RackLabelSearchResult>> {
  try {
    const user = await requireStorePermissionAnywhere('inventory.racks.view');
    const parsed = rackLabelSearchSchema.safeParse(input);
    if (!parsed.success) throw new ValidationError('Invalid rack search.');
    return ok(await searchRackLabelRacks(user, { ...parsed.data, storeId: parsed.data.storeId || null }));
  } catch (error) {
    return toActionResult(error);
  }
}

/** Resolves the ENTIRE matching rack set for "Select all" — never just the loaded page. */
export async function listAllRackLabelRacksAction(input: unknown): Promise<ActionResult<RackLabelSelectAllResult>> {
  try {
    const user = await requireStorePermissionAnywhere('inventory.racks.view');
    const parsed = rackLabelSelectAllSchema.safeParse(input);
    if (!parsed.success) throw new ValidationError('Invalid rack selection.');
    return ok(await listAllRackLabelRacks(user, { ...parsed.data, storeId: parsed.data.storeId || null }));
  } catch (error) {
    return toActionResult(error);
  }
}
