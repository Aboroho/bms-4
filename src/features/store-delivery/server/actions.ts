'use server';

import { revalidatePath } from 'next/cache';
import { guardedAction } from '@/lib/action-guard';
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

/** Store delivery charges feed order entry and every connected storefront. */
function refreshDeliverySurfaces(storeId: string) {
  revalidatePath('/settings/delivery');
  revalidatePath(`/settings/delivery/${storeId}`);
  revalidatePath('/orders/new');
  revalidatePath('/ecommerce');
  revalidatePath('/ecommerce/docs');
}

export const saveStoreDeliveryDefaultAction = guardedAction(
  { permissions: ['settings.manage'], schema: updateStoreDeliveryDefaultSchema, module: 'settings', action: 'STORE_DELIVERY_DEFAULT_UPDATE', entityType: 'Store' },
  async ({ input, user }) => {
    const result = await updateStoreDefaultDeliveryCharge(user, input);
    refreshDeliverySurfaces(input.storeId);
    return result;
  },
);

export const createStoreDeliveryGroupAction = guardedAction(
  { permissions: ['settings.manage'], schema: createStoreDeliveryGroupSchema, module: 'settings', action: 'STORE_DELIVERY_GROUP_CREATE', entityType: 'Store' },
  async ({ input, user }) => {
    const result = await createStoreDeliveryGroup(user, input);
    refreshDeliverySurfaces(input.storeId);
    return result;
  },
);

export const updateStoreDeliveryGroupAction = guardedAction(
  { permissions: ['settings.manage'], schema: updateStoreDeliveryGroupSchema, module: 'settings', action: 'STORE_DELIVERY_GROUP_UPDATE', entityType: 'Store' },
  async ({ input, user }) => {
    const result = await updateStoreDeliveryGroup(user, input);
    refreshDeliverySurfaces(result.storeId);
    return result;
  },
);

export const deleteStoreDeliveryGroupAction = guardedAction(
  { permissions: ['settings.manage'], schema: deleteStoreDeliveryGroupSchema, module: 'settings', action: 'STORE_DELIVERY_GROUP_DELETE', entityType: 'Store' },
  async ({ input, user }) => {
    const result = await deleteStoreDeliveryGroup(user, input);
    refreshDeliverySurfaces(result.storeId);
    return result;
  },
);

export const moveStoreDeliveryGroupAction = guardedAction(
  { permissions: ['settings.manage'], schema: moveStoreDeliveryGroupSchema, module: 'settings', action: 'STORE_DELIVERY_GROUP_REORDER', entityType: 'Store' },
  async ({ input, user }) => {
    const result = await moveStoreDeliveryGroup(user, input);
    refreshDeliverySurfaces(result.storeId);
    return result;
  },
);

export const previewStoreDeliveryRatesAction = guardedAction(
  { permissions: ['settings.manage'], schema: previewStoreDeliveryRatesSchema, module: 'settings', action: 'STORE_DELIVERY_PREVIEW', entityType: 'Store' },
  async ({ input }) => previewStoreDeliveryRatesForStore(input.storeId),
);
