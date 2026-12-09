"use server";

import { cookies } from "next/headers";
import { revalidatePath } from "next/cache";
import { requireActor, canAccessStore } from "@/lib/auth/session";
import { activeStoreCookieName } from "@/lib/stores/context";

export async function setActiveStoreAction(formData: FormData): Promise<void> {
  const actor = await requireActor();
  const value = String(formData.get("storeId") ?? "");
  if (value !== "all" && !canAccessStore(actor, value)) throw new Error("You cannot switch to an unassigned store.");
  if (value === "all" && !actor.isAdministrator) throw new Error("Only administrators can view all stores.");
  const jar = await cookies();
  jar.set(activeStoreCookieName, value, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 60 * 60 * 24 * 180,
  });
  revalidatePath("/", "layout");
}
