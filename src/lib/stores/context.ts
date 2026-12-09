import "server-only";

import { cookies } from "next/headers";
import { prisma } from "@/lib/db";
import type { Actor } from "@/lib/auth/session";

const ACTIVE_STORE_COOKIE = "solecarry-active-store";

export async function getStoreContext(actor: Actor) {
  const stores = await prisma.store.findMany({
    where: actor.isAdministrator
      ? { status: "ACTIVE" }
      : { id: { in: actor.assignedStoreIds }, status: "ACTIVE" },
    select: { id: true, code: true, name: true, type: true },
    orderBy: { name: "asc" },
  });
  const cookieStore = await cookies();
  const requested = cookieStore.get(ACTIVE_STORE_COOKIE)?.value;
  const canSelectAll = actor.isAdministrator;
  const requestedIsValid = requested === "all" && canSelectAll || stores.some((store) => store.id === requested);
  const fallback = actor.primaryStoreId && stores.some((store) => store.id === actor.primaryStoreId)
    ? actor.primaryStoreId
    : stores[0]?.id ?? null;
  const selectedStoreId = requestedIsValid ? (requested === "all" ? null : requested ?? null) : (canSelectAll ? null : fallback);
  return {
    stores,
    selectedStoreId,
    selectedStoreName: selectedStoreId ? stores.find(({ id }) => id === selectedStoreId)?.name ?? "Store" : "All stores",
    canSelectAll,
  };
}

export const activeStoreCookieName = ACTIVE_STORE_COOKIE;
