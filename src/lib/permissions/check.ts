import { ADMIN_ONLY_PERMISSIONS, type PermissionKey } from "@/lib/permissions/keys";

export type PermissionContext = { isAdministrator: boolean; permissions: ReadonlySet<string> };

export function hasPermission(context: PermissionContext, permission: PermissionKey): boolean {
  if (ADMIN_ONLY_PERMISSIONS.has(permission)) return context.isAdministrator;
  return context.isAdministrator || context.permissions.has(permission);
}

export function canGrantPermission(context: PermissionContext, permission: PermissionKey): boolean {
  if (ADMIN_ONLY_PERMISSIONS.has(permission)) return context.isAdministrator;
  return context.isAdministrator || context.permissions.has("roles.manage");
}

export function canAccessAssignedStore(context: { isAdministrator: boolean; assignedStoreIds: readonly string[] }, storeId: string): boolean {
  return context.isAdministrator || context.assignedStoreIds.includes(storeId);
}
