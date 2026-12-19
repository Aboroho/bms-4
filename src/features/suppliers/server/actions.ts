'use server';

import { revalidatePath } from 'next/cache';
import { guardedAction } from '@/lib/action-guard';
import { supplierDeleteSchema, supplierSchema, supplierToggleSchema } from '@/features/suppliers/schemas/suppliers.schema';
import { createSupplier, deleteSupplier, setSupplierActive, updateSupplier } from '@/features/suppliers/application/commands';

const revalidate = () => {
  revalidatePath('/suppliers');
  revalidatePath('/purchases');
};

export const createSupplierAction = guardedAction(
  { permissions: ['suppliers.manage'], schema: supplierSchema, module: 'suppliers', action: 'CREATE', entityType: 'Supplier' },
  async ({ input, user }) => {
    const result = await createSupplier(user, input);
    revalidate();
    return result;
  },
);

export const updateSupplierAction = guardedAction(
  { permissions: ['suppliers.manage'], schema: supplierSchema.extend({}), module: 'suppliers', action: 'UPDATE', entityType: 'Supplier' },
  async ({ input, user }) => {
    if (!input.id) throw new Error('Supplier id is required.');
    await updateSupplier(user, { ...input, id: input.id });
    revalidate();
    return { id: input.id };
  },
);

export const toggleSupplierAction = guardedAction(
  { permissions: ['suppliers.manage'], schema: supplierToggleSchema, module: 'suppliers', action: 'TOGGLE', entityType: 'Supplier' },
  async ({ input, user }) => {
    await setSupplierActive(user, input);
    revalidate();
    return { id: input.id };
  },
);

export const deleteSupplierAction = guardedAction(
  { permissions: ['suppliers.manage'], schema: supplierDeleteSchema, module: 'suppliers', action: 'DELETE', entityType: 'Supplier' },
  async ({ input, user }) => {
    await deleteSupplier(user, input);
    revalidate();
    return { id: input.id };
  },
);
