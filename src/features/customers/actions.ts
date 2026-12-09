"use server";

import { revalidatePath } from "next/cache";
import { requirePermission } from "@/lib/auth/session";
import { customerCreateSchema, customerStatusSchema, customerUpdateSchema } from "@/features/customers/schemas";
import { createCustomer, setCustomerStatus, updateCustomer } from "@/features/customers/service";

export async function createCustomerAction(input: unknown) {
  const actor = await requirePermission("customers.create");
  const parsed = customerCreateSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: parsed.error.issues[0]?.message ?? "Check customer details." };
  try {
    const customer = await createCustomer(actor, parsed.data);
    revalidatePath("/customers");
    revalidatePath("/orders/new");
    revalidatePath("/activity");
    return { ok: true, message: `${customer.name} was added.`, id: customer.id };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : "Could not save the customer." };
  }
}

export async function updateCustomerAction(customerId: string, input: unknown) {
  const actor = await requirePermission("customers.edit");
  const parsed = customerUpdateSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: parsed.error.issues[0]?.message ?? "Check customer details." };
  try {
    const customer = await updateCustomer(actor, customerId, parsed.data);
    revalidatePath("/customers");
    revalidatePath(`/customers/${customerId}`);
    revalidatePath("/orders/new");
    revalidatePath("/activity");
    return { ok: true, message: `${customer.name} was updated.`, id: customer.id };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : "Could not update the customer." };
  }
}

export async function setCustomerStatusAction(input: unknown) {
  const parsed = customerStatusSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: parsed.error.issues[0]?.message ?? "Could not update customer status." };
  const actor = await requirePermission(parsed.data.status === "ARCHIVED" ? "customers.archive" : "customers.restore");
  try {
    const customer = await setCustomerStatus(actor, parsed.data);
    revalidatePath("/customers");
    revalidatePath(`/customers/${customer.id}`);
    revalidatePath("/orders/new");
    revalidatePath("/activity");
    return { ok: true, message: `${customer.name} was ${customer.status === "ARCHIVED" ? "archived" : "restored"}.` };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : "Could not update customer status." };
  }
}
