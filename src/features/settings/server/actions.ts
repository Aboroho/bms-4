'use server';

import { revalidatePath } from 'next/cache';
import { globalAction } from '@/lib/action-guard';
import { can, requireAnyPermission } from '@/lib/auth/authorize';

import {
  attributeImageSupportSchema,
  attributeSchema,
  attributeValueSchema,
  brandSchema,
  categoryParentSchema,
  categorySchema,
  deleteTaxonomySchema,
  generalSettingsSchema,
  renameAttributeValueSchema,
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
  renameAttributeValue,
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


const refreshCatalogue = () => {
  revalidatePath('/settings/catalog');
  revalidatePath('/catalogue/setting');
  revalidatePath('/catalog');
  revalidatePath('/products/new');
  revalidatePath('/products');
};

export const saveGeneralSettingsAction = globalAction({ permissions: ['business.settings.manage'], schema: generalSettingsSchema, module: 'settings', action: 'UPDATE', entityType: 'AppSetting' },
  async ({ input, user }) => {
    await saveGeneralSettings(user, {
      general: {
        businessName: input.businessName,
        address: input.address,
        phone: input.phone,
        email: input.email,
        logoUrl: input.logoUrl,
        dashboardIconUrl: input.dashboardIconUrl,
        dashboardSubtitle: input.dashboardSubtitle,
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
    revalidatePath('/catalogue/setting');
    // The business identity renders in the dashboard and authentication
    // layouts (and their metadata) on every route — bust the layout
    // hierarchy so the new name/logo apply everywhere immediately.
    revalidatePath('/', 'layout');
    return { saved: true };
  },
);

export const createCategoryAction = globalAction({ permissions: ['catalog.categories.manage'], schema: categorySchema, module: 'settings', action: 'CREATE', entityType: 'Category' },
  async ({ input, user }) => {
    const result = await createCategory(user, input);
    refreshCatalogue();
    return result;
  },
);

export const toggleCategoryAction = globalAction({ permissions: ['catalog.categories.manage'], schema: toggleActiveSchema, module: 'settings', action: 'TOGGLE', entityType: 'Category' },
  async ({ input, user }) => {
    await updateCategory(user, input);
    refreshCatalogue();
    return { id: input.id };
  },
);

export const createBrandAction = globalAction({ permissions: ['catalog.brands.manage'], schema: brandSchema, module: 'settings', action: 'CREATE', entityType: 'Brand' },
  async ({ input, user }) => {
    const result = await createBrand(user, input);
    refreshCatalogue();
    return result;
  },
);

export const toggleBrandAction = globalAction({ permissions: ['catalog.brands.manage'], schema: toggleActiveSchema, module: 'settings', action: 'TOGGLE', entityType: 'Brand' },
  async ({ input, user }) => {
    await updateBrand(user, input);
    refreshCatalogue();
    return { id: input.id };
  },
);

export const createAttributeAction = globalAction({ permissions: ['catalog.attributes.manage'], schema: attributeSchema, module: 'settings', action: 'CREATE', entityType: 'Attribute' },
  async ({ input, user }) => {
    const result = await createAttribute(user, input);
    refreshCatalogue();
    return result;
  },
);

export const addAttributeValueAction = globalAction({ permissions: ['catalog.attributes.manage'], schema: attributeValueSchema, module: 'settings', action: 'VALUE', entityType: 'AttributeValue' },
  async ({ input, user }) => {
    // Adding a value also gives it to every product that already uses the
    // attribute, inside the same transaction — that propagation is the fix for
    // "new value never appeared on existing products".
    const result = await addAttributeValueAndPropagate(user, input);
    refreshCatalogue();
    return result;
  },
);

export const toggleAttributeAction = globalAction({ permissions: ['catalog.attributes.manage'], schema: toggleActiveSchema, module: 'settings', action: 'TOGGLE', entityType: 'Attribute' },
  async ({ input, user }) => {
    await setAttributeActive(user, input);
    refreshCatalogue();
    return { id: input.id };
  },
);

export const toggleAttributeValueAction = globalAction({ permissions: ['catalog.attributes.manage'], schema: toggleActiveSchema, module: 'settings', action: 'TOGGLE', entityType: 'AttributeValue' },
  async ({ input, user }) => {
    await setAttributeValueActive(user, input);
    refreshCatalogue();
    return { id: input.id };
  },
);

export const renameCategoryAction = globalAction({ permissions: ['catalog.categories.manage'], schema: renameTaxonomySchema, module: 'settings', action: 'RENAME', entityType: 'Category' },
  async ({ input, user }) => {
    const result = await renameCategory(user, input);
    refreshCatalogue();
    return result;
  },
);

export const moveCategoryAction = globalAction({ permissions: ['catalog.categories.manage'], schema: categoryParentSchema, module: 'settings', action: 'MOVE', entityType: 'Category' },
  async ({ input, user }) => {
    const result = await setCategoryParent(user, input);
    refreshCatalogue();
    return result;
  },
);

export const deleteCategoryAction = globalAction({ permissions: ['catalog.categories.manage'], schema: deleteTaxonomySchema, module: 'settings', action: 'DELETE', entityType: 'Category' },
  async ({ input, user }) => {
    const result = await deleteCategory(user, input);
    refreshCatalogue();
    return result;
  },
);

export const renameBrandAction = globalAction({ permissions: ['catalog.brands.manage'], schema: renameTaxonomySchema, module: 'settings', action: 'RENAME', entityType: 'Brand' },
  async ({ input, user }) => {
    const result = await renameBrand(user, input);
    refreshCatalogue();
    return result;
  },
);

export const deleteBrandAction = globalAction({ permissions: ['catalog.brands.manage'], schema: deleteTaxonomySchema, module: 'settings', action: 'DELETE', entityType: 'Brand' },
  async ({ input, user }) => {
    const result = await deleteBrand(user, input);
    refreshCatalogue();
    return result;
  },
);

export const renameAttributeAction = globalAction({ permissions: ['catalog.attributes.manage'], schema: renameTaxonomySchema, module: 'settings', action: 'RENAME', entityType: 'Attribute' },
  async ({ input, user }) => {
    const result = await renameAttribute(user, input);
    refreshCatalogue();
    return result;
  },
);

export const setAttributeImageSupportAction = globalAction({ permissions: ['catalog.attributes.manage'], schema: attributeImageSupportSchema, module: 'settings', action: 'TOGGLE_IMAGES', entityType: 'Attribute' },
  async ({ input, user }) => {
    const result = await setAttributeSupportsImages(user, input);
    refreshCatalogue();
    return result;
  },
);

export const deleteAttributeAction = globalAction({ permissions: ['catalog.attributes.manage'], schema: deleteTaxonomySchema, module: 'settings', action: 'DELETE', entityType: 'Attribute' },
  async ({ input, user }) => {
    const result = await deleteAttribute(user, input);
    refreshCatalogue();
    return result;
  },
);

export const restoreAttributeValueAction = globalAction({ permissions: ['catalog.attributes.manage'], schema: toggleActiveSchema.pick({ id: true }), module: 'settings', action: 'RESTORE', entityType: 'AttributeValue' },
  async ({ input, user }) => {
    const result = await restoreAttributeValue(user, input);
    refreshCatalogue();
    return result;
  },
);

export const renameAttributeValueAction = globalAction({ permissions: ['catalog.attributes.manage'], schema: renameAttributeValueSchema, module: 'settings', action: 'RENAME', entityType: 'AttributeValue' },
  async ({ input, user }) => {
    const result = await renameAttributeValue(user, input);
    refreshCatalogue();
    return result;
  },
);

export const deleteAttributeValueAction = globalAction({ permissions: ['catalog.attributes.manage'], schema: deleteTaxonomySchema, module: 'settings', action: 'DELETE', entityType: 'AttributeValue' },
  async ({ input, user }) => {
    const result = await deleteAttributeValue(user, input);
    refreshCatalogue();
    return result;
  },
);

/** Small helper so the admin pages can confirm the caller is allowed in. */
export async function assertCanManageCatalogue(): Promise<void> {
  await requireAnyPermission('catalog.categories.manage', 'catalog.brands.manage', 'catalog.attributes.manage');
}
