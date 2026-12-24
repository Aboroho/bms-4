'use server';

import { revalidatePath } from 'next/cache';
import { globalAction } from '@/lib/action-guard';
import {
  createUserSchema,
  employeeSchema,
  permanentDeleteStoreSchema,
  resetPasswordSchema,
  roleSchema,
  setStoreActiveSchema,
  storeIdSchema,
  storeSchema,
  toggleSchema,
  updateRoleSchema,
  updateUserSchema,
} from '@/features/admin/schemas/admin.schema';
import { createRole, createUser, resetUserPassword, saveEmployee, toggleEmployee, updateRole, updateUser } from '@/features/admin/application/commands';
import {
  createStoreRecord,
  getStorePurgePreview,
  permanentlyDeleteStore,
  restoreStore,
  setStoreActiveState,
  softDeleteStore,
  updateStoreRecord,
} from '@/features/admin/application/commands/stores';

const refreshAdmin = () => {
  revalidatePath('/admin/users');
  revalidatePath('/admin/roles');
  revalidatePath('/admin/employees');
};

export const createUserAction = globalAction(
  { permissions: ['users.manage'], schema: createUserSchema, module: 'users', action: 'CREATE', entityType: 'User' },
  async ({ input, user }) => {
    const result = await createUser(user, input);
    refreshAdmin();
    return result;
  },
);

export const updateUserAction = globalAction(
  { permissions: ['users.manage'], schema: updateUserSchema, module: 'users', action: 'UPDATE', entityType: 'User' },
  async ({ input, user }) => {
    await updateUser(user, input);
    refreshAdmin();
    return { id: input.userId };
  },
);

export const resetPasswordAction = globalAction(
  { permissions: ['users.manage'], schema: resetPasswordSchema, module: 'users', action: 'PASSWORD_RESET', entityType: 'User' },
  async ({ input, user }) => {
    await resetUserPassword(user, input);
    refreshAdmin();
    return { id: input.userId };
  },
);

export const createRoleAction = globalAction(
  { permissions: ['roles.manage'], schema: roleSchema, module: 'roles', action: 'CREATE', entityType: 'Role' },
  async ({ input, user }) => {
    // The server independently re-derives the effective set from these direct
    // selections and choices; nothing the browser computed is trusted.
    const result = await createRole(user, input);
    refreshAdmin();
    return result;
  },
);

export const updateRoleAction = globalAction(
  { permissions: ['roles.manage'], schema: updateRoleSchema, module: 'roles', action: 'UPDATE', entityType: 'Role' },
  async ({ input, user }) => {
    await updateRole(user, input);
    refreshAdmin();
    return { id: input.roleId };
  },
);

export const saveEmployeeAction = globalAction(
  { permissions: ['employees.manage'], schema: employeeSchema, module: 'employees', action: 'SAVE', entityType: 'Employee' },
  async ({ input, user }) => {
    const result = await saveEmployee(user, input, input.employeeId);
    refreshAdmin();
    return result;
  },
);

export const toggleEmployeeAction = globalAction(
  { permissions: ['employees.manage'], schema: toggleSchema, module: 'employees', action: 'TOGGLE', entityType: 'Employee' },
  async ({ input, user }) => {
    await toggleEmployee(user, input);
    refreshAdmin();
    return { id: input.id };
  },
);

// ---------------------------------------------------------------------------
// Store management (Administration → Store Management). Every action is gated
// server-side by the GLOBAL `stores.manage` permission through globalAction;
// the lifecycle rules are re-checked inside the commands themselves.
// ---------------------------------------------------------------------------

const refreshStores = () => {
  revalidatePath('/admin/stores');
  revalidatePath('/admin/users');
};

export const createStoreAction = globalAction(
  { permissions: ['stores.manage'], schema: storeSchema, module: 'stores', action: 'CREATE', entityType: 'Store' },
  async ({ input, user }) => {
    const result = await createStoreRecord(user, {
      name: input.name,
      code: input.code,
      type: input.type,
      address: input.address ?? null,
      phone: input.phone ?? null,
      defaultDeliveryCharge: input.defaultDeliveryCharge,
    });
    refreshStores();
    return result;
  },
);

export const updateStoreAction = globalAction(
  { permissions: ['stores.manage'], schema: storeSchema, module: 'stores', action: 'UPDATE', entityType: 'Store' },
  async ({ input, user }) => {
    if (!input.storeId) throw new Error('storeId is required');
    const result = await updateStoreRecord(user, input.storeId, {
      name: input.name,
      code: input.code,
      type: input.type,
      address: input.address ?? null,
      phone: input.phone ?? null,
      defaultDeliveryCharge: input.defaultDeliveryCharge,
    });
    refreshStores();
    return result;
  },
);

export const setStoreActiveAction = globalAction(
  { permissions: ['stores.manage'], schema: setStoreActiveSchema, module: 'stores', action: 'SET_ACTIVE', entityType: 'Store' },
  async ({ input, user }) => {
    const result = await setStoreActiveState(user, input.storeId, input.isActive);
    refreshStores();
    return result;
  },
);

export const softDeleteStoreAction = globalAction(
  { permissions: ['stores.manage'], schema: storeIdSchema, module: 'stores', action: 'SOFT_DELETE', entityType: 'Store' },
  async ({ input, user }) => {
    const result = await softDeleteStore(user, input.storeId);
    refreshStores();
    return result;
  },
);

export const restoreStoreAction = globalAction(
  { permissions: ['stores.manage'], schema: storeIdSchema, module: 'stores', action: 'RESTORE', entityType: 'Store' },
  async ({ input, user }) => {
    const result = await restoreStore(user, input.storeId);
    refreshStores();
    return result;
  },
);

export const permanentlyDeleteStoreAction = globalAction(
  { permissions: ['stores.manage'], schema: permanentDeleteStoreSchema, module: 'stores', action: 'PERMANENT_DELETE', entityType: 'Store' },
  async ({ input, user }) => {
    const result = await permanentlyDeleteStore(user, input.storeId, input.confirmText);
    refreshStores();
    return result;
  },
);

/**
 * Read-only purge preview for the permanent-deletion dialog: the store's
 * identity, the counts of every record the purge would remove, and the
 * cross-store dependencies that currently block it. Gated exactly like the
 * mutation — UI visibility is never the authorization.
 */
export const getStorePurgePreviewAction = globalAction(
  { permissions: ['stores.manage'], schema: storeIdSchema, module: 'stores', action: 'PURGE_PREVIEW', entityType: 'Store' },
  async ({ input, user }) => {
    const preview = await getStorePurgePreview(user, input.storeId);
    return preview;
  },
);
