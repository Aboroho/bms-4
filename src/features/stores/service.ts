import "server-only";

import { Prisma } from "@prisma/client";
import type { Actor } from "@/lib/auth/session";
import { prisma } from "@/lib/db";
import { writeActivity } from "@/lib/activity/write";
import type { StoreInput } from "@/features/stores/schemas";

function assertStoreManage(actor: Actor) {
  if (!actor.isAdministrator) throw new Error("Only administrators can manage stores.");
}

export async function createStore(actor: Actor, input: StoreInput) {
  assertStoreManage(actor);
  return prisma.$transaction(async (tx) => {
    const store = await tx.store.create({
      data: {
        code: input.code.toUpperCase(),
        name: input.name,
        type: input.type,
        address: input.address || null,
        phone: input.phone || null,
        status: input.status,
      },
      select: { id: true, code: true, name: true },
    });
    await writeActivity(tx, {
      actorId: actor.id,
      actorLabel: actor.name,
      module: "STORES",
      recordType: "Store",
      recordId: store.id,
      action: "Store created",
      after: { code: store.code, name: store.name, type: input.type, status: input.status },
    });
    return store;
  });
}

export async function updateStore(actor: Actor, storeId: string, input: StoreInput) {
  assertStoreManage(actor);
  return prisma.$transaction(async (tx) => {
    const current = await tx.store.findUnique({ where: { id: storeId } });
    if (!current) throw new Error("Store not found.");
    const updated = await tx.store.update({
      where: { id: storeId },
      data: {
        code: input.code.toUpperCase(),
        name: input.name,
        type: input.type,
        address: input.address || null,
        phone: input.phone || null,
        status: input.status,
      },
      select: { id: true, code: true, name: true },
    });
    await writeActivity(tx, {
      actorId: actor.id,
      actorLabel: actor.name,
      module: "STORES",
      recordType: "Store",
      recordId: storeId,
      action: input.status === "ARCHIVED" && current.status !== "ARCHIVED" ? "Store archived" : "Store updated",
      before: { code: current.code, name: current.name, type: current.type, status: current.status },
      after: { code: updated.code, name: updated.name, type: input.type, status: input.status },
    });
    return updated;
  }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
}
