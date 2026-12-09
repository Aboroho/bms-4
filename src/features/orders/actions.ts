"use server";

import { revalidatePath } from "next/cache";
import { requirePermission } from "@/lib/auth/session";
import { orderCreateSchema } from "@/features/orders/schemas";
import { confirmOrder, createOrder, findCustomerMatches, markOrderDispatched } from "@/features/orders/service";

export async function customerMatchAction(phone: string, storeId: string) {
  const actor = await requirePermission("orders.create");
  try {
    return { ok: true, matches: await findCustomerMatches(actor, storeId, phone) };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : "Could not search customers.", matches: [] };
  }
}

export async function createOrderAction(input: unknown) {
  const actor = await requirePermission("orders.create");
  const parsed = orderCreateSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: parsed.error.issues[0]?.message ?? "Check order details." };
  try {
    const result = await createOrder(actor, parsed.data);
    revalidatePath("/orders");
    revalidatePath("/inventory");
    revalidatePath("/customers");
    revalidatePath("/activity");
    return { ok: true, message: result.alreadyRecorded ? `Order ${result.number} was already saved.` : `Order ${result.number} created.`, id: result.id, number: result.number };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : "Could not create order." };
  }
}

export async function confirmOrderAction(orderId: string) {
  const actor = await requirePermission("orders.confirm");
  try {
    const number = await confirmOrder(actor, orderId);
    revalidatePath("/orders"); revalidatePath(`/orders/${orderId}`); revalidatePath("/inventory"); revalidatePath("/activity");
    return { ok: true, message: `Order ${number} confirmed and stock reserved.` };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : "Could not confirm order." };
  }
}

export async function markOrderDispatchedAction(orderId: string, idempotencyKey: string) {
  const actor = await requirePermission("orders.dispatch");
  try {
    await markOrderDispatched(actor, orderId, idempotencyKey);
    revalidatePath("/orders"); revalidatePath(`/orders/${orderId}`); revalidatePath("/inventory"); revalidatePath("/activity");
    return { ok: true, message: "Order marked dispatched. On-hand stock was deducted and current cost was snapshotted." };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : "Could not mark order dispatched." };
  }
}
