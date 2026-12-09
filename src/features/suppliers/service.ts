import "server-only";

import { Prisma } from "@prisma/client";
import type { Actor } from "@/lib/auth/session";
import { prisma } from "@/lib/db";
import { writeActivity } from "@/lib/activity/write";
import type { SupplierInput } from "@/features/suppliers/schemas";

export async function createSupplier(actor: Actor, input: SupplierInput) {
  return prisma.$transaction(async (tx) => {
    const supplier = await tx.supplier.create({
      data: {
        name: input.name,
        contactPerson: input.contactPerson || null,
        phone: input.phone || null,
        email: input.email.toLowerCase() || null,
        address: input.address || null,
        note: input.note || null,
        status: input.status,
      },
      select: { id: true, name: true },
    });
    await writeActivity(tx, {
      actorId: actor.id,
      actorLabel: actor.name,
      module: "SUPPLIERS",
      recordType: "Supplier",
      recordId: supplier.id,
      action: "Supplier created",
      after: { name: supplier.name, status: input.status },
    });
    return supplier;
  });
}

export async function updateSupplier(actor: Actor, supplierId: string, input: SupplierInput) {
  return prisma.$transaction(async (tx) => {
    const current = await tx.supplier.findUnique({ where: { id: supplierId } });
    if (!current) throw new Error("Supplier not found.");
    const updated = await tx.supplier.update({
      where: { id: supplierId },
      data: {
        name: input.name,
        contactPerson: input.contactPerson || null,
        phone: input.phone || null,
        email: input.email.toLowerCase() || null,
        address: input.address || null,
        note: input.note || null,
        status: input.status,
      },
      select: { id: true, name: true },
    });
    await writeActivity(tx, {
      actorId: actor.id,
      actorLabel: actor.name,
      module: "SUPPLIERS",
      recordType: "Supplier",
      recordId: supplierId,
      action: input.status === "ARCHIVED" && current.status !== "ARCHIVED" ? "Supplier archived" : "Supplier updated",
      before: { name: current.name, status: current.status },
      after: { name: input.name, status: input.status },
    });
    return updated;
  }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
}
