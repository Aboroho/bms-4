import "server-only";

import type { Actor } from "@/lib/auth/session";
import { assertStoreAccess } from "@/lib/auth/session";
import { hasPermission } from "@/lib/permissions/check";
import { prisma } from "@/lib/db";

function assertStoreView(actor: Actor) {
  if (!hasPermission(actor, "stores.view") && !hasPermission(actor, "stores.manage")) {
    throw new Error("You do not have permission to view stores.");
  }
}

export async function getStores(actor: Actor, query = "") {
  assertStoreView(actor);
  const search = query.trim().slice(0, 100);
  return prisma.store.findMany({
    where: {
      ...(actor.isAdministrator ? {} : { id: { in: actor.assignedStoreIds } }),
      ...(search ? { OR: [{ name: { contains: search } }, { code: { contains: search } }, { phone: { contains: search } }] } : {}),
    },
    orderBy: [{ status: "asc" }, { name: "asc" }],
    select: {
      id: true, code: true, name: true, type: true, status: true, address: true, phone: true, createdAt: true,
      _count: { select: { userAccess: true, balances: true, orders: true, purchases: true } },
    },
  });
}

export async function getStore(actor: Actor, storeId: string) {
  assertStoreView(actor);
  if (!actor.isAdministrator) assertStoreAccess(actor, storeId);
  return prisma.store.findUnique({
    where: { id: storeId },
    include: {
      _count: { select: { userAccess: true, balances: true, orders: true, purchases: true, sourceTransfers: true, destinationTransfers: true } },
    },
  });
}
