"use server";

import { revalidatePath } from "next/cache";
import { requirePermission } from "@/lib/auth/session";
import { purchaseSchema, receivePurchaseSchema } from "@/features/purchasing/schemas";
import { createPurchase, receivePurchase } from "@/features/purchasing/service";

export async function createPurchaseAction(input: unknown) {
  const actor = await requirePermission("purchases.create");
  const parsed = purchaseSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: parsed.error.issues[0]?.message ?? "Check purchase details." };
  try {
    const result = await createPurchase(actor, parsed.data);
    revalidatePath("/purchases");
    revalidatePath("/activity");
    return { ok: true, message: `Purchase ${result.number} created.`, id: result.id };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : "Could not create purchase." };
  }
}

export async function receivePurchaseAction(input: unknown) {
  const actor = await requirePermission("purchases.receive");
  const parsed = receivePurchaseSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: parsed.error.issues[0]?.message ?? "Check receiving quantities and actual costs." };
  try {
    const result = await receivePurchase(actor, parsed.data);
    revalidatePath("/purchases");
    revalidatePath(`/purchases/${parsed.data.purchaseId}`);
    revalidatePath("/inventory");
    revalidatePath("/activity");
    return { ok: true, message: result.alreadyRecorded ? "This receipt was already recorded." : "Stock received. Catalogue current cost was not changed.", id: result.id };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : "Could not receive stock." };
  }
}
