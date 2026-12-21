'use server';

import { revalidatePath } from 'next/cache';
import { guardedAction } from '@/lib/action-guard';
import {
  attributeImageSupportSchema,
  attributeSchema,
  attributeValueSchema,
  brandSchema,
  categoryParentSchema,
  categorySchema,
  deleteTaxonomySchema,
  generalSettingsSchema,
  renameTaxonomySchema,
  toggleActiveSchema,
} from '@/features/settings/schemas/settings.schema';
import {
  addAttributeValueAndPropagate,
  createAttribute,
  createBrand,
  createCategory,
  deleteAttribute,
  deleteAttributeValue,
  deleteBrand,
  deleteCategory,
  renameAttribute,
  renameBrand,
  renameCategory,
  restoreAttributeValue,
  saveGeneralSettings,
  setAttributeActive,
  setAttributeSupportsImages,
  setAttributeValueActive,
  setCategoryParent,
  updateBrand,
  updateCategory,
} from '@/features/settings/application/commands';
import { requirePermission } from '@/lib/auth/session';

const refreshCatalogue = () => {
  revalidatePath('/settings/catalog');
  revalidatePath('/catalog');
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
    // Adding a value also gives it to every product that already uses the
    // attribute, inside the same transaction — that propagation is the fix for
    // "new value never appeared on existing products".
    const result = await addAttributeValueAndPropagate(user, input);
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

export const renameCategoryAction = guardedAction(
  { permissions: ['catalog_settings.manage'], schema: renameTaxonomySchema, module: 'settings', action: 'RENAME', entityType: 'Category' },
  async ({ input, user }) => {
    const result = await renameCategory(user, input);
    refreshCatalogue();
    return result;
  },
);

export const moveCategoryAction = guardedAction(
  { permissions: ['catalog_settings.manage'], schema: categoryParentSchema, module: 'settings', action: 'MOVE', entityType: 'Category' },
  async ({ input, user }) => {
    const result = await setCategoryParent(user, input);
    refreshCatalogue();
    return result;
  },
);

export const deleteCategoryAction = guardedAction(
  { permissions: ['catalog_settings.manage'], schema: deleteTaxonomySchema, module: 'settings', action: 'DELETE', entityType: 'Category' },
  async ({ input, user }) => {
    const result = await deleteCategory(user, input);
    refreshCatalogue();
    return result;
  },
);

export const renameBrandAction = guardedAction(
  { permissions: ['catalog_settings.manage'], schema: renameTaxonomySchema, module: 'settings', action: 'RENAME', entityType: 'Brand' },
  async ({ input, user }) => {
    const result = await renameBrand(user, input);
    refreshCatalogue();
    return result;
  },
);

export const deleteBrandAction = guardedAction(
  { permissions: ['catalog_settings.manage'], schema: deleteTaxonomySchema, module: 'settings', action: 'DELETE', entityType: 'Brand' },
  async ({ input, user }) => {
    const result = await deleteBrand(user, input);
    refreshCatalogue();
    return result;
  },
);

export const renameAttributeAction = guardedAction(
  { permissions: ['catalog_settings.manage'], schema: renameTaxonomySchema, module: 'settings', action: 'RENAME', entityType: 'Attribute' },
  async ({ input, user }) => {
    const result = await renameAttribute(user, input);
    refreshCatalogue();
    return result;
  },
);

export const setAttributeImageSupportAction = guardedAction(
  { permissions: ['catalog_settings.manage'], schema: attributeImageSupportSchema, module: 'settings', action: 'TOGGLE_IMAGES', entityType: 'Attribute' },
  async ({ input, user }) => {
    const result = await setAttributeSupportsImages(user, input);
    refreshCatalogue();
    return result;
  },
);

export const deleteAttributeAction = guardedAction(
  { permissions: ['catalog_settings.manage'], schema: deleteTaxonomySchema, module: 'settings', action: 'DELETE', entityType: 'Attribute' },
  async ({ input, user }) => {
    const result = await deleteAttribute(user, input);
    refreshCatalogue();
    return result;
  },
);

export const restoreAttributeValueAction = guardedAction(
  { permissions: ['catalog_settings.manage'], schema: toggleActiveSchema.pick({ id: true }), module: 'settings', action: 'RESTORE', entityType: 'AttributeValue' },
  async ({ input, user }) => {
    const result = await restoreAttributeValue(user, input);
    refreshCatalogue();
    return result;
  },
);

export const deleteAttributeValueAction = guardedAction(
  { permissions: ['catalog_settings.manage'], schema: deleteTaxonomySchema, module: 'settings', action: 'DELETE', entityType: 'AttributeValue' },
  async ({ input, user }) => {
    const result = await deleteAttributeValue(user, input);
    refreshCatalogue();
    return result;
  },
);

/** Small helper so the admin pages can confirm the caller is allowed in. */
export async function assertCanManageCatalogue(): Promise<void> {
  await requirePermission('catalog_settings.manage');
}
