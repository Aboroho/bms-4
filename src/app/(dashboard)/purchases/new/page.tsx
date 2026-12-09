import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { PageHeader } from "@/components/shared/page-header";
import { PurchaseForm } from "@/features/purchasing/components/purchase-form";
import { getPurchaseFormOptions } from "@/features/purchasing/queries";
import { requirePermission } from "@/lib/auth/session";

export default async function NewPurchasePage() {
  const actor = await requirePermission("purchases.create");
  const options = await getPurchaseFormOptions(actor);
  const defaultStoreId = actor.primaryStoreId ?? options.stores[0]?.id ?? "";
  return <>
    <PageHeader eyebrow="Purchasing" title="Add purchase" description="Create a planned order for supplier stock. This does not change on-hand quantities or current product cost." />
    {!options.suppliers.length ? <div className="banner banner-warning mb-4">No active supplier is available. <Link href="/suppliers/new" className="ml-1 underline">Add a supplier <ArrowRight size={12} className="inline" /></Link></div> : null}
    {options.stores.length ? <PurchaseForm {...options} defaultStoreId={defaultStoreId} canViewCosts={actor.isAdministrator || actor.permissions.has("costs.view")} /> : <div className="banner banner-warning">No active assigned store is available. Ask an administrator to assign you to a store.</div>}
  </>;
}
