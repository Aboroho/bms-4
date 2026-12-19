'use server';

import { revalidatePath } from 'next/cache';
import { guardedAction } from '@/lib/action-guard';
import {
  createUserSchema,
  employeeSchema,
  resetPasswordSchema,
  roleSchema,
  toggleSchema,
  updateRoleSchema,
  updateUserSchema,
} from '@/features/admin/schemas/admin.schema';
import {
  createRole,
  createUser,
  resetUserPassword,
  saveEmployee,
  toggleEmployee,
  updateRole,
  updateUser,
} from '@/features/admin/service';

const refreshAdmin = () => {
  revalidatePath('/admin/users');
  revalidatePath('/admin/roles');
  revalidatePath('/admin/employees');
};

export const createUserAction = guardedAction(
  { permissions: ['users.manage'], schema: createUserSchema, module: 'users', action: 'CREATE', entityType: 'User' },
  async ({ input, user }) => {
    const result = await createUser(user, input);
    refreshAdmin();
    return result;
  },
);

export const updateUserAction = guardedAction(
  { permissions: ['users.manage'], schema: updateUserSchema, module: 'users', action: 'UPDATE', entityType: 'User' },
  async ({ input, user }) => {
    await updateUser(user, input);
    refreshAdmin();
    return { id: input.userId };
  },
);

export const resetPasswordAction = guardedAction(
  { permissions: ['users.manage'], schema: resetPasswordSchema, module: 'users', action: 'PASSWORD_RESET', entityType: 'User' },
  async ({ input, user }) => {
    await resetUserPassword(user, input);
    refreshAdmin();
    return { id: input.userId };
  },
);

export const createRoleAction = guardedAction(
  { permissions: ['roles.manage'], schema: roleSchema, module: 'roles', action: 'CREATE', entityType: 'Role' },
  async ({ input, user }) => {
    const result = await createRole(user, input);
    refreshAdmin();
    return result;
  },
);

export const updateRoleAction = guardedAction(
  { permissions: ['roles.manage'], schema: updateRoleSchema, module: 'roles', action: 'UPDATE', entityType: 'Role' },
  async ({ input, user }) => {
    await updateRole(user, input);
    refreshAdmin();
    return { id: input.roleId };
  },
);

export const saveEmployeeAction = guardedAction(
  { permissions: ['employees.manage'], schema: employeeSchema, module: 'employees', action: 'SAVE', entityType: 'Employee' },
  async ({ input, user }) => {
    const result = await saveEmployee(user, input, input.employeeId);
    refreshAdmin();
    return result;
  },
);

export const toggleEmployeeAction = guardedAction(
  { permissions: ['employees.manage'], schema: toggleSchema, module: 'employees', action: 'TOGGLE', entityType: 'Employee' },
  async ({ input, user }) => {
    await toggleEmployee(user, input);
    refreshAdmin();
    return { id: input.id };
  },
);
