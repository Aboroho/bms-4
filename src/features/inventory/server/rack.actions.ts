'use server';

import { revalidatePath } from 'next/cache';


import { toActionResult } from '@/lib/errors';
import { rackInSchema, rackOutSchema, rackOutPlanSchema, rackManagementSchema, rackPickRequestSchema, rackStorePreferenceSchema, rackDetailSchema, rackTransferPageSchema, rackTransferSchema, rackVariantDetailSchema } from '@/features/inventory/schemas/rack.schema';
import { storeAction } from '@/lib/action-guard';
import { requireUser } from '@/lib/auth/session';
import {
  applyRackOutPlan,
  applyRackTask,
  createRack,
  deleteRack,
  renumberRack,
  transferRackStock,
  setRackStorePreference,
} from '@/features/inventory/application/commands/racks';
import {
  createRackOutPlan,
  getRackCardDetails,
  getVariantRackDetails,
  listRackTransferItems,
} from '@/features/inventory/application/queries/rack-queries';

export const mutateRackManagementAction = storeAction({
    permissions: ['inventory.racks.manage'],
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

export const applyRackInAction = storeAction({ permissions: ['inventory.racks.in'], schema: rackInSchema, module: 'inventory.racks', action: 'RACK_IN', entityType: 'RackStock' },
  async ({ input, user }) => {
    const result = await applyRackTask(user, input);
    revalidateRackPages();
    return result;
  },
);

export const applyRackOutAction = storeAction({ permissions: ['inventory.racks.out'], schema: rackOutSchema, module: 'inventory.racks', action: 'RACK_OUT', entityType: 'RackStock' },
  async ({ input, user }) => {
    const result = await applyRackTask(user, input);
    revalidateRackPages();
    return result;
  },
);

export const applyRackOutPlanAction = storeAction({ permissions: ['inventory.racks.out'], schema: rackOutPlanSchema, module: 'inventory.racks', action: 'DEFAULT_RACK_OUT', entityType: 'RackStock' },
  async ({ input, user }) => {
    const result = await applyRackOutPlan(user, input);
    revalidateRackPages();
    return result;
  },
);

export const transferRackStockAction = storeAction({ permissions: ['inventory.racks.transfer'], schema: rackTransferSchema, module: 'inventory.racks', action: 'RACK_TRANSFER', entityType: 'InventoryRack' },
  async ({ input, user }) => {
    const result = await transferRackStock(user, input);
    revalidateRackPages();
    return result;
  },
);

export const loadRackCardDetailsAction = storeAction({ permissions: ['inventory.racks.view'], schema: rackDetailSchema, module: 'inventory.racks', action: 'VIEW_RACK_DETAILS', entityType: 'InventoryRack' },
  async ({ input, user }) => getRackCardDetails(user, input.storeId, input.rackId),
);

export const loadVariantRackDetailsAction = storeAction({ permissions: ['inventory.racks.view'], schema: rackVariantDetailSchema, module: 'inventory.racks', action: 'VIEW_VARIANT_RACKS', entityType: 'RackStock' },
  async ({ input, user }) => getVariantRackDetails(user, input.storeId, input.stockItemId),
);

export const createRackOutPlanAction = storeAction({ permissions: ['inventory.racks.out'], schema: rackPickRequestSchema, module: 'inventory.racks', action: 'CREATE_RACK_OUT_PLAN', entityType: 'RackStock' },
  async ({ input, user }) => createRackOutPlan(user, input),
);

export const loadRackTransferItemsAction = storeAction({ permissions: ['inventory.racks.transfer'], schema: rackTransferPageSchema, module: 'inventory.racks', action: 'VIEW_RACK_TRANSFER_ITEMS', entityType: 'RackStock' },
  async ({ input, user }) => listRackTransferItems(user, input),
);

/** Rack store is a profile preference, separate from the global store switcher. */
export async function setRackStorePreferenceAction(rawInput: unknown): Promise<{ ok: boolean; error?: string }> {
  try {
    const user = await requireUser();
    const parsed = rackStorePreferenceSchema.safeParse(rawInput);
    if (!parsed.success) return { ok: false, error: 'Choose an accessible store.' };
    await setRackStorePreference(user, parsed.data.storeId);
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
