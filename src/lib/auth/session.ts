import "server-only";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/db";
import type { PermissionKey } from "@/lib/permissions/keys";
import { isServerConfigured } from "@/lib/env";
import { hasPermission } from "@/lib/permissions/check";

export type Actor = {
  id: string;
  name: string;
  email: string;
  roleName: string;
  isAdministrator: boolean;
  primaryStoreId: string | null;
  assignedStoreIds: string[];
  permissions: ReadonlySet<string>;
};

export async function getActor(): Promise<Actor | null> {
  if (!isServerConfigured()) return null;

  const session = await auth.api.getSession({ headers: await headers() });
  if (!session?.user?.id) return null;

  const user = await prisma.user.findUnique({
    where: { id: session.user.id },
    select: {
      id: true,
      name: true,
      email: true,
      isActive: true,
      primaryStoreId: true,
      role: {
        select: {
          name: true,
          isAdministrator: true,
          permissions: { select: { key: true } },
        },
      },
      assignedStores: { select: { storeId: true } },
    },
  });

  if (!user?.isActive || !user.role) return null;
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    roleName: user.role.name,
    isAdministrator: user.role.isAdministrator,
    primaryStoreId: user.primaryStoreId,
    assignedStoreIds: user.assignedStores.map(({ storeId }) => storeId),
    permissions: new Set(user.role.permissions.map(({ key }) => key)),
  };
}

export async function requireActor(): Promise<Actor> {
  if (!isServerConfigured()) redirect("/setup");
  const actor = await getActor();
  if (!actor) redirect("/login");
  return actor;
}

export async function requirePermission(permission: PermissionKey): Promise<Actor> {
  const actor = await requireActor();
  if (!hasPermission(actor, permission)) {
    throw new Error("You do not have permission to perform this action.");
  }
  return actor;
}

export async function requireAnyPermission(permissions: readonly PermissionKey[]): Promise<Actor> {
  const actor = await requireActor();
  if (!permissions.some((permission) => hasPermission(actor, permission))) {
    throw new Error("You do not have permission to perform this action.");
  }
  return actor;
}

export function canAccessStore(actor: Actor, storeId: string): boolean {
  return actor.isAdministrator || actor.assignedStoreIds.includes(storeId);
}

export function assertStoreAccess(actor: Actor, storeId: string): void {
  if (!canAccessStore(actor, storeId)) {
    throw new Error("You do not have access to this store.");
  }
}

export async function actorCan(actor: Actor, permission: PermissionKey): Promise<boolean> {
  return hasPermission(actor, permission);
}
