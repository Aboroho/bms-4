import { PageHeader } from "@/components/shared/page-header";
import { OrderForm } from "@/features/orders/components/order-form";
import { getOrderFormOptions } from "@/features/orders/queries";
import { requirePermission } from "@/lib/auth/session";
import { getStoreContext } from "@/lib/stores/context";

export default async function CreateOrderPage() {
  const actor = await requirePermission("orders.create");
  const [options, storeContext] = await Promise.all([getOrderFormOptions(actor), getStoreContext(actor)]);
  const defaultStoreId = storeContext.selectedStoreId ?? actor.primaryStoreId ?? options.stores[0]?.id ?? "";
  return <><PageHeader eyebrow="Orders" title="Create order" description="Capture customer details, select products and review the final amount before saving." />{options.stores.length ? <OrderForm {...options} defaultStoreId={defaultStoreId} canEditPrice={actor.isAdministrator || actor.permissions.has("orders.edit_price")} /> : <div className="banner banner-warning">No active assigned store is available. Ask an administrator to assign you to a store before creating orders.</div>}</>;
}
