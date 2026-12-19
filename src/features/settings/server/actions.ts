'use server';

import { revalidatePath } from 'next/cache';
import { guardedAction } from '@/lib/action-guard';
import {
  attributeSchema,
  attributeValueSchema,
  brandSchema,
  categorySchema,
  generalSettingsSchema,
  toggleActiveSchema,
} from '@/features/settings/schemas/settings.schema';
import {
  addAttributeValue,
  createAttribute,
  createBrand,
  createCategory,
  saveGeneralSettings,
  setAttributeActive,
  setAttributeValueActive,
  updateBrand,
  updateCategory,
} from '@/features/settings/service';
import { requirePermission } from '@/lib/auth/session';

const refreshCatalogue = () => {
  revalidatePath('/settings/catalog');
  revalidatePath('/products/new');
  revalidatePath('/products');
};

export const saveGeneralSettingsAction = guardedAction(
  { permissions: ['settings.manage'], schema: generalSettingsSchema, module: 'settings', action: 'UPDATE', entityType: 'AppSetting' },
  async ({ input, user }) => {
    await saveGeneralSettings(user, {
      general: {
        businessName: input.businessName,
        address: input.address,
        phone: input.phone,
        email: input.email,
        logoUrl: input.logoUrl,
        dateFormat: input.dateFormat,
        timeFormat: input.timeFormat,
        numberFormat: input.numberFormat,
      },
      inventory: {
        lowStockThreshold: input.lowStockThreshold,
        adjustmentReasons: ['Stock count correction', 'Lost', 'Found', 'Sample or gift', 'Write-off damaged', 'Other'],
      },
      finance: {
        orderAttentionHours: input.orderAttentionHours,
        refundMethods: ['Cash', 'bKash', 'Nagad', 'Bank transfer', 'Other'],
        refundReasons: ['Returned item', 'Price adjustment', 'Exchange settlement', 'Other'],
        defaultDeliveryCharge: input.defaultDeliveryCharge,
      },
    });
    revalidatePath('/settings/general');
    revalidatePath('/overview');
    revalidatePath('/settings/catalog');
    return { saved: true };
  },
);

export const createCategoryAction = guardedAction(
  { permissions: ['catalog_settings.manage'], schema: categorySchema, module: 'settings', action: 'CREATE', entityType: 'Category' },
  async ({ input, user }) => {
    const result = await createCategory(user, input);
    refreshCatalogue();
    return result;
  },
);

export const toggleCategoryAction = guardedAction(
  { permissions: ['catalog_settings.manage'], schema: toggleActiveSchema, module: 'settings', action: 'TOGGLE', entityType: 'Category' },
  async ({ input, user }) => {
    await updateCategory(user, input);
    refreshCatalogue();
    return { id: input.id };
  },
);

export const createBrandAction = guardedAction(
  { permissions: ['catalog_settings.manage'], schema: brandSchema, module: 'settings', action: 'CREATE', entityType: 'Brand' },
  async ({ input, user }) => {
    const result = await createBrand(user, input);
    refreshCatalogue();
    return result;
  },
);

export const toggleBrandAction = guardedAction(
  { permissions: ['catalog_settings.manage'], schema: toggleActiveSchema, module: 'settings', action: 'TOGGLE', entityType: 'Brand' },
  async ({ input, user }) => {
    await updateBrand(user, input);
    refreshCatalogue();
    return { id: input.id };
  },
);

export const createAttributeAction = guardedAction(
  { permissions: ['catalog_settings.manage'], schema: attributeSchema, module: 'settings', action: 'CREATE', entityType: 'Attribute' },
  async ({ input, user }) => {
    const result = await createAttribute(user, input);
    refreshCatalogue();
    return result;
  },
);

export const addAttributeValueAction = guardedAction(
  { permissions: ['catalog_settings.manage'], schema: attributeValueSchema, module: 'settings', action: 'VALUE', entityType: 'AttributeValue' },
  async ({ input, user }) => {
    const result = await addAttributeValue(user, input);
    refreshCatalogue();
    return result;
  },
);

export const toggleAttributeAction = guardedAction(
  { permissions: ['catalog_settings.manage'], schema: toggleActiveSchema, module: 'settings', action: 'TOGGLE', entityType: 'Attribute' },
  async ({ input, user }) => {
    await setAttributeActive(user, input);
    refreshCatalogue();
    return { id: input.id };
  },
);

export const toggleAttributeValueAction = guardedAction(
  { permissions: ['catalog_settings.manage'], schema: toggleActiveSchema, module: 'settings', action: 'TOGGLE', entityType: 'AttributeValue' },
  async ({ input, user }) => {
    await setAttributeValueActive(user, input);
    refreshCatalogue();
    return { id: input.id };
  },
);

/** Small helper so the admin pages can confirm the caller is allowed in. */
export async function assertCanManageCatalogue(): Promise<void> {
  await requirePermission('catalog_settings.manage');
}
