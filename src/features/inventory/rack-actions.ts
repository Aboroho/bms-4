'use server';

import { revalidatePath } from 'next/cache';
import { guardedAction } from '@/lib/action-guard';
import { rackMutationSchema } from '@/features/inventory/rack-schemas';
import {
  applyRackTask,
  createRack,
  deleteRack,
  renumberRack,
  setRackStock,
} from '@/features/inventory/racks';

export const mutateRackAction = guardedAction(
  {
    permissions: ['inventory.racks.manage'],
    schema: rackMutationSchema,
    module: 'inventory.racks',
    action: 'MUTATE',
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
      case 'SET_STOCK':
        result = await setRackStock(user, input);
        break;
      case 'APPLY_TASK':
        result = await applyRackTask(user, input);
        break;
    }
    revalidatePath('/inventory/racks');
    return result;
  },
);
