import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft, Edit3, MapPin, Phone, UserRound } from "lucide-react";
import { PageHeader } from "@/components/shared/page-header";
import { StatusBadge } from "@/components/shared/status-badge";
import { CustomerStatusAction } from "@/features/customers/components/customer-status-action";
import { getCustomer } from "@/features/customers/queries";
import { getStoreContext } from "@/lib/stores/context";
import { formatDhakaDate } from "@/lib/dates";
import { requirePermission } from "@/lib/auth/session";

export default async function CustomerDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const actor = await requirePermission("customers.view");
  const [{ id }, store] = await Promise.all([params, getStoreContext(actor)]);
  const customer = await getCustomer(actor, id, store.selectedStoreId);
  if (!customer) notFound();
  const canEdit = actor.isAdministrator || actor.permissions.has("customers.edit");
  const canArchive = actor.isAdministrator || actor.permissions.has("customers.archive");
  const canRestore = actor.isAdministrator || actor.permissions.has("customers.restore");
  const canViewOrders = actor.isAdministrator || actor.permissions.has("orders.view");
  return <>
    <PageHeader eyebrow={`People / Customers${customer.homeStore ? ` · ${customer.homeStore.name}` : ""}`} title={customer.name} description={`Customer profile created ${formatDhakaDate(customer.createdAt)}.`} action={<div className="flex flex-wrap items-center gap-2"><Link href="/customers" className="button button-secondary"><ArrowLeft size={15} />List</Link>{canEdit && customer.status !== "ARCHIVED" ? <Link href={`/customers/${customer.id}/edit`} className="button button-primary"><Edit3 size={15} />Edit</Link> : null}<CustomerStatusAction customerId={customer.id} version={customer.version} archived={customer.status === "ARCHIVED"} allowed={customer.status === "ARCHIVED" ? canRestore : canArchive} /></div>} />
    {customer.status === "ARCHIVED" ? <div className="banner banner-warning mb-4">This customer is archived and cannot be selected for new orders until restored.</div> : null}
    <div className="grid gap-4 xl:grid-cols-[minmax(0,1.2fr)_minmax(300px,.8fr)]">
      <section className="card form-section">
        <div className="flex items-center justify-between gap-3"><div><h2 className="form-section-title">Contact information</h2><p className="form-section-desc">Customer data is scoped through the current store or assigned stores.</p></div><StatusBadge status={customer.status} /></div>
        <dl className="mt-5 grid gap-4 sm:grid-cols-2">
          <div className="flex gap-3"><UserRound size={16} className="mt-0.5 text-slate-400" /><div><dt className="field-label">Name</dt><dd className="text-[12px] font-medium text-slate-700">{customer.name}</dd></div></div>
          <div className="flex gap-3"><Phone size={16} className="mt-0.5 text-slate-400" /><div><dt className="field-label">Primary phone</dt><dd className="text-[12px] font-medium text-slate-700">{customer.phone ?? "Not provided"}</dd>{customer.alternatePhone ? <dd className="mt-1 text-[10px] text-slate-400">Alternative: {customer.alternatePhone}</dd> : null}</div></div>
          {customer.note ? <div className="sm:col-span-2"><dt className="field-label">Internal note</dt><dd className="whitespace-pre-wrap text-[12px] leading-5 text-slate-600">{customer.note}</dd></div> : null}
        </dl>
        <div className="mt-6 border-t border-slate-100 pt-5"><h3 className="text-[12px] font-semibold text-slate-700">Saved addresses</h3>{customer.addresses.length ? <div className="mt-3 space-y-2">{customer.addresses.map((address) => <div key={address.id} className="flex gap-3 rounded-xl border border-slate-100 bg-[#fafcfb] p-3"><MapPin size={15} className="mt-0.5 shrink-0 text-[#5c7869]" /><div className="min-w-0"><div className="text-[10px] font-semibold text-slate-700">{address.label ?? "Address"}{address.isDefault ? <span className="ml-2 rounded-full bg-[#eaf3ed] px-2 py-0.5 text-[9px] text-[#4d755a]">Default</span> : null}</div><p className="mt-1 text-[11px] leading-5 text-slate-600">{address.addressLine}, {address.area ? `${address.area}, ` : ""}{address.district}</p>{address.additionalInfo ? <p className="text-[10px] text-slate-400">{address.additionalInfo}</p> : null}</div></div>)}</div> : <p className="mt-2 text-[11px] text-slate-400">No saved address. An address can be added when the profile is edited or when an order is created.</p>}</div>
      </section>
      <aside className="card form-section">
        <div className="flex items-center justify-between"><div><h2 className="form-section-title">Order history</h2><p className="form-section-desc">Only orders from stores you can access are shown.</p></div><span className="rounded-full bg-slate-100 px-2.5 py-1 text-[10px] text-slate-500">{canViewOrders ? customer._count.orders : "—"}</span></div>
        {canViewOrders && customer.orders.length ? <div className="mt-4 divide-y divide-slate-100">{customer.orders.map((order) => <Link key={order.id} href={`/orders/${order.id}`} className="flex items-center gap-3 py-3 hover:bg-slate-50"><span className="min-w-0 flex-1"><span className="block text-[11px] font-semibold text-slate-700">{order.number}</span><span className="mt-1 block text-[9px] text-slate-400">{formatDhakaDate(order.orderAt)} · {order.store.name}</span></span><StatusBadge status={order.status} /></Link>)}</div> : <div className="mt-5 rounded-xl border border-dashed border-slate-200 p-5 text-center text-[11px] text-slate-400">{canViewOrders ? "No orders in the current store scope." : "Order history requires orders.view."}</div>}
      </aside>
    </div>
  </>;
}
