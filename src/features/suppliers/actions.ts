"use server";

import { revalidatePath } from "next/cache";
import { requirePermission } from "@/lib/auth/session";
import { supplierSchema } from "@/features/suppliers/schemas";
import { createSupplier, updateSupplier } from "@/features/suppliers/service";

export async function createSupplierAction(input: unknown) {
  const actor = await requirePermission("suppliers.manage");
  const parsed = supplierSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: parsed.error.issues[0]?.message ?? "Check supplier details." };
  try {
    const supplier = await createSupplier(actor, parsed.data);
    revalidatePath("/suppliers");
    revalidatePath("/activity");
    return { ok: true, message: `${supplier.name} was added.`, id: supplier.id };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : "Could not save the supplier." };
  }
}

export async function updateSupplierAction(supplierId: string, input: unknown) {
  const actor = await requirePermission("suppliers.manage");
  const parsed = supplierSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: parsed.error.issues[0]?.message ?? "Check supplier details." };
  try {
    const supplier = await updateSupplier(actor, supplierId, parsed.data);
    revalidatePath("/suppliers");
    revalidatePath(`/suppliers/${supplier.id}`);
    revalidatePath("/activity");
    return { ok: true, message: `${supplier.name} was updated.`, id: supplier.id };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : "Could not update the supplier." };
  }
}
