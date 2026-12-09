import { PageHeader } from "@/components/shared/page-header";
import { AdjustmentForm } from "@/features/inventory/components/adjustment-form";
import { getAdjustmentOptions } from "@/features/inventory/adjustment-options";
import { requirePermission } from "@/lib/auth/session";
import { hasPermission } from "@/lib/permissions/check";

export default async function InventoryAdjustmentPage() {
  const actor = await requirePermission("inventory.adjust");
  const options = await getAdjustmentOptions(actor);
  return <><PageHeader eyebrow="Inventory" title="Adjust stock" description="Record a justified stock count correction, loss, sample or damaged write-off." />{options.stores.length ? <AdjustmentForm {...options} initialStoreId={actor.primaryStoreId ?? options.stores[0]?.id ?? ""} canOverride={hasPermission(actor, "inventory.override")} /> : <div className="banner banner-warning">No active assigned store is available. Ask an administrator to assign you to a store.</div>}</>;
}
