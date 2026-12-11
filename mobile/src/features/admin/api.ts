import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiAction, apiQuery } from '@/api/client';

export type AdminUser = {
  id: string;
  name: string;
  email: string;
  username: string;
  phone?: string | null;
  isActive: boolean;
  mustChangePassword: boolean;
  lastLoginAt?: string | null;
  createdAt: string;
  role: { id: string; name: string; isAdministrator: boolean };
  stores: Array<{ store: { id: string; name: string } }>;
  employee?: { id: string } | null;
};

export type AdminRole = {
  id: string;
  name: string;
  description?: string | null;
  isAdministrator: boolean;
  isSystem: boolean;
  version: number;
  _count?: { users: number };
  rolePermissions: Array<{ permission: { key: string } }>;
};

export type AdminEmployee = {
  id: string;
  name: string;
  phone?: string | null;
  email?: string | null;
  address?: string | null;
  designation?: string | null;
  joinDate?: string | null;
  isActive: boolean;
  userId?: string | null;
  user?: { id: string; email: string; username: string } | null;
};

export const adminKeys = {
  all: ['admin'] as const,
  users: ['admin', 'users'] as const,
  roles: ['admin', 'roles'] as const,
  employees: ['admin', 'employees'] as const,
};

export function useAdminUsers() {
  return useQuery({
    queryKey: adminKeys.users,
    queryFn: () =>
      apiQuery<{ users: AdminUser[]; roles: Array<{ id: string; name: string }>; stores: Array<{ id: string; name: string }> }>('admin/users'),
  });
}

export function useRoles() {
  return useQuery({
    queryKey: adminKeys.roles,
    queryFn: () => apiQuery<AdminRole[]>('admin/roles'),
  });
}

export function useEmployees() {
  return useQuery({
    queryKey: adminKeys.employees,
    queryFn: () => apiQuery<{ employees: AdminEmployee[]; users: AdminUser[] }>('admin/employees'),
  });
}

function useAdminInvalidation() {
  const queryClient = useQueryClient();
  return () => {
    queryClient.invalidateQueries({ queryKey: adminKeys.all });
    queryClient.invalidateQueries({ queryKey: ['me'] });
  };
}

export function useCreateUser() {
  const invalidate = useAdminInvalidation();
  return useMutation({
    mutationFn: (input: {
      name: string;
      email: string;
      username: string;
      phone?: string | null;
      roleId: string;
      storeIds: string[];
      primaryStoreId?: string | null;
      password: string;
      mustChangePassword: boolean;
    }) => apiAction<{ id: string }>('admin/create-user', input),
    onSuccess: invalidate,
  });
}

export function useUpdateUser(userId: string) {
  const invalidate = useAdminInvalidation();
  return useMutation({
    mutationFn: (input: {
      name: string;
      phone?: string | null;
      roleId: string;
      storeIds: string[];
      isActive: boolean;
    }) => apiAction<{ id: string }>('admin/update-user', { userId, ...input }),
    onSuccess: invalidate,
  });
}

export function useResetUserPassword(userId: string) {
  const invalidate = useAdminInvalidation();
  return useMutation({
    mutationFn: (input: { password: string; mustChangePassword: boolean }) =>
      apiAction<{ id: string }>('admin/reset-user-password', { userId, ...input }),
    onSuccess: invalidate,
  });
}

export function useCreateRole() {
  const invalidate = useAdminInvalidation();
  return useMutation({
    mutationFn: (input: { name: string; description?: string | null; permissions: string[] }) =>
      apiAction<{ id: string }>('admin/create-role', input),
    onSuccess: invalidate,
  });
}

export function useUpdateRole(roleId: string) {
  const invalidate = useAdminInvalidation();
  return useMutation({
    mutationFn: (input: { name: string; description?: string | null; permissions: string[]; expectedVersion: number }) =>
      apiAction<{ id: string }>('admin/update-role', { roleId, ...input }),
    onSuccess: invalidate,
  });
}

export function useSaveEmployee() {
  const invalidate = useAdminInvalidation();
  return useMutation({
    mutationFn: (input: {
      employeeId?: string;
      name: string;
      phone?: string | null;
      email?: string | null;
      address?: string | null;
      designation?: string | null;
      joinDate?: string | null;
      userId?: string | null;
      isActive: boolean;
    }) => apiAction<{ id: string }>('admin/save-employee', input),
    onSuccess: invalidate,
  });
}

export function useToggleEmployee(employeeId: string) {
  const invalidate = useAdminInvalidation();
  return useMutation({
    mutationFn: (isActive: boolean) => apiAction<{ id: string }>('admin/toggle-employee', { id: employeeId, isActive }),
    onSuccess: invalidate,
  });
}
