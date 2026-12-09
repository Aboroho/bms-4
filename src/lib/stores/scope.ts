import "server-only";

import type { Actor } from "@/lib/auth/session";
import { assertStoreAccess } from "@/lib/auth/session";

export function accessibleStoreWhere(actor: Actor, selectedStoreId: string | null) {
  if (selectedStoreId) {
    assertStoreAccess(actor, selectedStoreId);
    return { storeId: selectedStoreId };
  }
  if (actor.isAdministrator) return {};
  return { storeId: { in: actor.assignedStoreIds } };
}

export function accessibleStoreIds(actor: Actor, selectedStoreId: string | null): string[] | null {
  if (selectedStoreId) {
    assertStoreAccess(actor, selectedStoreId);
    return [selectedStoreId];
  }
  return actor.isAdministrator ? null : actor.assignedStoreIds;
}
