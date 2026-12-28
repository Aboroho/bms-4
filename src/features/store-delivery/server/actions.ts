'use server';

import { revalidatePath } from 'next/cache';

import {
  createStoreDeliveryGroupSchema,
  deleteStoreDeliveryGroupSchema,
  moveStoreDeliveryGroupSchema,
  previewStoreDeliveryRatesSchema,
  updateStoreDeliveryDefaultSchema,
  updateStoreDeliveryGroupSchema,
} from '@/features/store-delivery/schemas/store-delivery.schema';
import {
  createStoreDeliveryGroup,
  deleteStoreDeliveryGroup,
  moveStoreDeliveryGroup,
  updateStoreDefaultDeliveryCharge,
  updateStoreDeliveryGroup,
} from '@/features/store-delivery/application/commands/store-delivery';
import { previewStoreDeliveryRatesForStore } from '@/features/store-delivery/application/queries/store-delivery-queries';
import { resourceStoreAction, storeAction } from '@/lib/action-guard';
import { prisma } from '@/lib/db';

/** The store that owns the delivery-charge group addressed by the payload. */
async function groupStoreFromInput(input: { groupId?: unknown }): Promise<string | null> {
  if (typeof input?.groupId !== 'string' || !input.groupId) return null;
  const group = await prisma.storeDeliveryChargeGroup.findUnique({ where: { id: input.groupId }, select: { storeId: true } });
  return group?.storeId ?? null;
}

/** Store delivery charges feed order entry and every connected storefront. */
function refreshDeliverySurfaces(storeId: string) {
  revalidatePath('/settings/delivery');
  revalidatePath(`/settings/delivery/${storeId}`);
  revalidatePath('/order/delivery_charge');
  revalidatePath(`/order/delivery_charge/${storeId}`);
  revalidatePath('/orders/new');
  revalidatePath('/ecommerce');
  revalidatePath('/ecommerce/docs');
}

export const saveStoreDeliveryDefaultAction = storeAction({ permissions: ['store.delivery.manage'], schema: updateStoreDeliveryDefaultSchema, module: 'settings', action: 'STORE_DELIVERY_DEFAULT_UPDATE', entityType: 'Store', targetStoreFromInput: (input) => input.storeId },
  async ({ input, user }) => {
    const result = await updateStoreDefaultDeliveryCharge(user, input);
    refreshDeliverySurfaces(input.storeId);
    return result;
  },
);

export const createStoreDeliveryGroupAction = storeAction({ permissions: ['store.delivery.manage'], schema: createStoreDeliveryGroupSchema, module: 'settings', action: 'STORE_DELIVERY_GROUP_CREATE', entityType: 'Store', targetStoreFromInput: (input) => input.storeId },
  async ({ input, user }) => {
    const result = await createStoreDeliveryGroup(user, input);
    refreshDeliverySurfaces(input.storeId);
    return result;
  },
);

export const updateStoreDeliveryGroupAction = resourceStoreAction({ permissions: ['store.delivery.manage'], schema: updateStoreDeliveryGroupSchema, module: 'settings', action: 'STORE_DELIVERY_GROUP_UPDATE', entityType: 'Store', resourceStoreFromInput: groupStoreFromInput },
  async ({ input, user }) => {
    const result = await updateStoreDeliveryGroup(user, input);
    refreshDeliverySurfaces(result.storeId);
    return result;
  },
);

export const deleteStoreDeliveryGroupAction = resourceStoreAction({ permissions: ['store.delivery.manage'], schema: deleteStoreDeliveryGroupSchema, module: 'settings', action: 'STORE_DELIVERY_GROUP_DELETE', entityType: 'Store', resourceStoreFromInput: groupStoreFromInput },
  async ({ input, user }) => {
    const result = await deleteStoreDeliveryGroup(user, input);
    refreshDeliverySurfaces(result.storeId);
    return result;
  },
);

export const moveStoreDeliveryGroupAction = resourceStoreAction({ permissions: ['store.delivery.manage'], schema: moveStoreDeliveryGroupSchema, module: 'settings', action: 'STORE_DELIVERY_GROUP_REORDER', entityType: 'Store', resourceStoreFromInput: groupStoreFromInput },
  async ({ input, user }) => {
    const result = await moveStoreDeliveryGroup(user, input);
    refreshDeliverySurfaces(result.storeId);
    return result;
  },
);

export const previewStoreDeliveryRatesAction = storeAction({ permissions: ['store.delivery.manage'], schema: previewStoreDeliveryRatesSchema, module: 'settings', action: 'STORE_DELIVERY_PREVIEW', entityType: 'Store', targetStoreFromInput: (input) => input.storeId },
  async ({ input }) => previewStoreDeliveryRatesForStore(input.storeId),
);
