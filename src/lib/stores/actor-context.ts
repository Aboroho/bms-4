import "server-only";

import { requireActor } from "@/lib/auth/session";
import { getStoreContext } from "@/lib/stores/context";

export async function getActorAndStore() {
  const actor = await requireActor();
  const store = await getStoreContext(actor);
  return { actor, store };
}
