import { AppShell } from "@/components/layout/app-shell";
import { requireActor } from "@/lib/auth/session";
import { getStoreContext } from "@/lib/stores/context";

export const dynamic = "force-dynamic";

export default async function DashboardLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  const actor = await requireActor();
  const storeContext = await getStoreContext(actor);
  return <AppShell actor={actor} {...storeContext}>{children}</AppShell>;
}
