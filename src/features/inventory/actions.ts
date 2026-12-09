"use server";

import { revalidatePath } from "next/cache";
import { requirePermission } from "@/lib/auth/session";
import { adjustmentSchema } from "@/features/inventory/schemas";
import { createInventoryAdjustment } from "@/features/inventory/service";

export async function adjustInventoryAction(input: unknown) {
  const actor = await requirePermission("inventory.adjust");
  const parsed = adjustmentSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: parsed.error.issues[0]?.message ?? "Check the adjustment details." };
  try {
    const result = await createInventoryAdjustment(actor, parsed.data);
    revalidatePath("/inventory");
    revalidatePath("/activity");
    return { ok: true, message: `Adjustment ${result.number} recorded.`, id: result.id };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : "Adjustment failed. Try again." };
  }
}
