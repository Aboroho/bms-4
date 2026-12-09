import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { PageHeader } from "@/components/shared/page-header";
import { CustomerForm } from "@/features/customers/components/customer-form";
import { getCustomerFormStores } from "@/features/customers/queries";
import { getStoreContext } from "@/lib/stores/context";
import { requirePermission } from "@/lib/auth/session";

export default async function NewCustomerPage() {
  const actor = await requirePermission("customers.create");
  const [stores, storeContext] = await Promise.all([getCustomerFormStores(actor), getStoreContext(actor)]);
  const defaultStoreId = storeContext.selectedStoreId ?? actor.primaryStoreId ?? stores[0]?.id ?? "";
  return <>
    <PageHeader eyebrow="People / Customers" title="Add customer" description="Create a customer profile without creating an order or changing inventory." action={<Link href="/customers" className="button button-secondary"><ArrowLeft size={15} />Customer list</Link>} />
    {stores.length ? <CustomerForm stores={stores} defaultStoreId={defaultStoreId} /> : <div className="banner banner-warning">No active assigned store is available. Ask an administrator to assign you to a store before creating customer records.</div>}
  </>;
}
