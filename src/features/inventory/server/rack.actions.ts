'use server';

import { Prisma } from '@prisma/client';
import { revalidatePath } from 'next/cache';
import { guardedAction } from '@/lib/action-guard';
import { canAccessStore, requireUser } from '@/lib/auth/session';
import { prisma } from '@/lib/db';
import { ForbiddenError, NotFoundError, toActionResult } from '@/lib/errors';
import { rackInSchema, rackOutSchema, rackOutPlanSchema, rackManagementSchema, rackPickRequestSchema, rackStorePreferenceSchema, rackDetailSchema, rackTransferPageSchema, rackTransferSchema, rackVariantDetailSchema } from '@/features/inventory/schemas/rack.schema';
import {
  applyRackOutPlan,
  applyRackTask,
  createRack,
  deleteRack,
  renumberRack,
  transferRackStock,
} from '@/features/inventory/application/commands/racks';
import {
  createRackOutPlan,
  getRackCardDetails,
  getVariantRackDetails,
  listRackTransferItems,
} from '@/features/inventory/application/queries/rack-queries';

const rackManagementPermissions = ['inventory.racks.manage'] as const;

export const mutateRackManagementAction = guardedAction(
  {
    permissions: [...rackManagementPermissions],
    schema: rackManagementSchema,
    module: 'inventory.racks',
    action: 'MANAGE_RACKS',
    entityType: 'InventoryRack',
  },
  async ({ input, user }) => {
    let result: unknown;
    switch (input.operation) {
      case 'CREATE':
        result = await createRack(user, input);
        break;
      case 'RENUMBER':
        result = await renumberRack(user, input);
        break;
      case 'DELETE':
        result = await deleteRack(user, input);
        break;
    }
    revalidateRackPages();
    return result;
  },
);

export const applyRackInAction = guardedAction(
  { permissions: ['inventory.racks.in'], schema: rackInSchema, module: 'inventory.racks', action: 'RACK_IN', entityType: 'RackStock' },
  async ({ input, user }) => {
    const result = await applyRackTask(user, input);
    revalidateRackPages();
    return result;
  },
);

export const applyRackOutAction = guardedAction(
  { permissions: ['inventory.racks.out'], schema: rackOutSchema, module: 'inventory.racks', action: 'RACK_OUT', entityType: 'RackStock' },
  async ({ input, user }) => {
    const result = await applyRackTask(user, input);
    revalidateRackPages();
    return result;
  },
);

export const applyRackOutPlanAction = guardedAction(
  { permissions: ['inventory.racks.out'], schema: rackOutPlanSchema, module: 'inventory.racks', action: 'DEFAULT_RACK_OUT', entityType: 'RackStock' },
  async ({ input, user }) => {
    const result = await applyRackOutPlan(user, input);
    revalidateRackPages();
    return result;
  },
);

export const transferRackStockAction = guardedAction(
  { permissions: ['inventory.racks.transfer'], schema: rackTransferSchema, module: 'inventory.racks', action: 'RACK_TRANSFER', entityType: 'InventoryRack' },
  async ({ input, user }) => {
    const result = await transferRackStock(user, input);
    revalidateRackPages();
    return result;
  },
);

export const loadRackCardDetailsAction = guardedAction(
  { permissions: ['inventory.racks.view'], schema: rackDetailSchema, module: 'inventory.racks', action: 'VIEW_RACK_DETAILS', entityType: 'InventoryRack' },
  async ({ input, user }) => getRackCardDetails(user, input.storeId, input.rackId),
);

export const loadVariantRackDetailsAction = guardedAction(
  { permissions: ['inventory.racks.view'], schema: rackVariantDetailSchema, module: 'inventory.racks', action: 'VIEW_VARIANT_RACKS', entityType: 'RackStock' },
  async ({ input, user }) => getVariantRackDetails(user, input.storeId, input.stockItemId),
);

export const createRackOutPlanAction = guardedAction(
  { permissions: ['inventory.racks.out'], schema: rackPickRequestSchema, module: 'inventory.racks', action: 'CREATE_RACK_OUT_PLAN', entityType: 'RackStock' },
  async ({ input, user }) => createRackOutPlan(user, input),
);

export const loadRackTransferItemsAction = guardedAction(
  { permissions: ['inventory.racks.transfer'], schema: rackTransferPageSchema, module: 'inventory.racks', action: 'VIEW_RACK_TRANSFER_ITEMS', entityType: 'RackStock' },
  async ({ input, user }) => listRackTransferItems(user, input),
);

/** Rack store is a profile preference, separate from the global store switcher. */
export async function setRackStorePreferenceAction(rawInput: unknown): Promise<{ ok: boolean; error?: string }> {
  try {
    const user = await requireUser();
    const parsed = rackStorePreferenceSchema.safeParse(rawInput);
    if (!parsed.success) return { ok: false, error: 'Choose an accessible store.' };
    const hasRackAccess = user.isAdministrator || [
      'inventory.racks.view',
      'inventory.racks.manage',
      'inventory.racks.in',
      'inventory.racks.out',
      'inventory.racks.transfer',
      'inventory.ready_parcel.view',
    ].some((permission) => user.permissions.has(permission as never));
    if (!hasRackAccess) throw new ForbiddenError('You do not have permission to use rack operations.');
    const storeId = parsed.data.storeId;
    if (!canAccessStore(user, storeId)) throw new ForbiddenError('You do not have access to that store.');
    const store = await prisma.store.findFirst({ where: { id: storeId, isActive: true }, select: { id: true } });
    if (!store) throw new NotFoundError('Store');
    const current = await prisma.user.findUnique({ where: { id: user.id }, select: { metadata: true } });
    const metadata = current?.metadata && typeof current.metadata === 'object' && !Array.isArray(current.metadata)
      ? current.metadata as Record<string, Prisma.JsonValue>
      : {};
    await prisma.user.update({
      where: { id: user.id },
      data: { metadata: { ...metadata, rackStoreId: storeId } as Prisma.InputJsonValue },
    });
    return { ok: true };
  } catch (error) {
    const result = toActionResult(error);
    return { ok: false, error: result.error };
  }
}

function revalidateRackPages() {
  revalidatePath('/inventory/racks');
  revalidatePath('/inventory/racks/pending');
  revalidatePath('/inventory/racks/transfer');
  revalidatePath('/inventory/racks/ready-parcel');
}
