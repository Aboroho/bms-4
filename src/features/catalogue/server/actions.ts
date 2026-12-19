'use server';

import { revalidatePath } from 'next/cache';
import { guardedAction } from '@/lib/action-guard';
import { archiveProduct, restoreProduct } from '@/features/catalogue/application/commands/product-lifecycle';
import { createProduct } from '@/features/catalogue/application/commands/create-product';
import { setVariantCost } from '@/features/catalogue/application/commands/set-variant-cost';
import { updateProduct } from '@/features/catalogue/application/commands/update-product';
import {
  archiveProductSchema,
  createProductSchema,
  setProductCostSchema,
  updateProductSchema,
} from '@/features/catalogue/schemas/catalogue.schema';

export const createProductAction = guardedAction(
  { permissions: ['products.create'], schema: createProductSchema, module: 'products', action: 'CREATE', entityType: 'Product' },
  async ({ input, user }) => {
    const result = await createProduct(user, input);
    revalidatePath('/products');
    revalidatePath('/inventory');
    return result;
  },
);

export const updateProductAction = guardedAction(
  { permissions: ['products.edit'], schema: updateProductSchema, module: 'products', action: 'UPDATE', entityType: 'Product' },
  async ({ input, user }) => {
    const result = await updateProduct(user, input);
    revalidatePath('/products');
    revalidatePath(`/products/${input.productId}`);
    revalidatePath('/inventory');
    return result;
  },
);

export const archiveProductAction = guardedAction(
  { permissions: ['products.archive'], schema: archiveProductSchema, module: 'products', action: 'ARCHIVE', entityType: 'Product' },
  async ({ input, user }) => {
    await archiveProduct(user, input.productId, input.reason);
    revalidatePath('/products');
    revalidatePath(`/products/${input.productId}`);
    return { id: input.productId };
  },
);

export const restoreProductAction = guardedAction(
  { permissions: ['products.restore'], schema: archiveProductSchema.pick({ productId: true }), module: 'products', action: 'RESTORE', entityType: 'Product' },
  async ({ input, user }) => {
    await restoreProduct(user, input.productId);
    revalidatePath('/products');
    revalidatePath(`/products/${input.productId}`);
    return { id: input.productId };
  },
);

export const setProductCostAction = guardedAction(
  { permissions: ['costs.view'], schema: setProductCostSchema, module: 'products', action: 'SET_COST', entityType: 'Product' },
  async ({ input, user }) => {
    await setVariantCost(user, input);
    revalidatePath(`/products/${input.productId}`);
    return { id: input.productId };
  },
);
