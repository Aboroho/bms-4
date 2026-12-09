"use server";

import { revalidatePath } from "next/cache";
import { requirePermission } from "@/lib/auth/session";
import { storeSchema } from "@/features/stores/schemas";
import { createStore, updateStore } from "@/features/stores/service";

export async function createStoreAction(input: unknown) {
  const actor = await requirePermission("stores.manage");
  const parsed = storeSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: parsed.error.issues[0]?.message ?? "Check store details." };
  try {
    const store = await createStore(actor, parsed.data);
    revalidatePath("/admin/stores");
    revalidatePath("/activity");
    return { ok: true, message: `${store.name} was added.`, id: store.id };
  } catch (error) {
    const message = error instanceof Error && "code" in error && error.code === "P2002" ? "That store code is already in use." : error instanceof Error ? error.message : "Could not save the store.";
    return { ok: false, message };
  }
}

export async function updateStoreAction(storeId: string, input: unknown) {
  const actor = await requirePermission("stores.manage");
  const parsed = storeSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: parsed.error.issues[0]?.message ?? "Check store details." };
  try {
    const store = await updateStore(actor, storeId, parsed.data);
    revalidatePath("/admin/stores");
    revalidatePath(`/admin/stores/${store.id}`);
    revalidatePath("/activity");
    return { ok: true, message: `${store.name} was updated.`, id: store.id };
  } catch (error) {
    const message = error instanceof Error && "code" in error && error.code === "P2002" ? "That store code is already in use." : error instanceof Error ? error.message : "Could not update the store.";
    return { ok: false, message };
  }
}
