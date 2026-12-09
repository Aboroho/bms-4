import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft, Edit3, MapPin, Phone, Users, Boxes, ShoppingBag } from "lucide-react";
import { PageHeader } from "@/components/shared/page-header";
import { StatusBadge } from "@/components/shared/status-badge";
import { getStore } from "@/features/stores/queries";
import { requirePermission } from "@/lib/auth/session";
import { hasPermission } from "@/lib/permissions/check";

export default async function StoreDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const actor = await requirePermission("stores.view");
  const { id } = await params;
  const store = await getStore(actor, id);
  if (!store) notFound();
  const canManage = hasPermission(actor, "stores.manage");
  return <>
    <PageHeader eyebrow="Administration / Stores" title={store.name} description={`${store.type === "WAREHOUSE" ? "Warehouse" : "Retail store"} · ${store.code}`} action={<div className="flex gap-2"><Link href="/admin/stores" className="button button-secondary"><ArrowLeft size={15} />List</Link>{canManage ? <Link href={`/admin/stores/${store.id}/edit`} className="button button-primary"><Edit3 size={15} />Edit store</Link> : null}</div>} />
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(280px,.7fr)]">
      <section className="card form-section">
        <div className="flex items-center justify-between"><div><h2 className="form-section-title">Location details</h2><p className="form-section-desc">Inactive and archived locations remain available in historical records.</p></div><StatusBadge status={store.status} /></div>
        <dl className="mt-5 grid gap-4 sm:grid-cols-2">
          <div><dt className="field-label">Store code</dt><dd className="text-[12px] font-medium text-slate-700">{store.code}</dd></div>
          <div><dt className="field-label">Location type</dt><dd className="text-[12px] font-medium text-slate-700">{store.type === "WAREHOUSE" ? "Warehouse" : "Retail store"}</dd></div>
          <div className="flex gap-3"><MapPin size={16} className="mt-0.5 text-slate-400" /><div><dt className="field-label">Address</dt><dd className="whitespace-pre-wrap text-[12px] leading-5 text-slate-700">{store.address ?? "Not provided"}</dd></div></div>
          <div className="flex gap-3"><Phone size={16} className="mt-0.5 text-slate-400" /><div><dt className="field-label">Phone</dt><dd className="text-[12px] text-slate-700">{store.phone ?? "Not provided"}</dd></div></div>
        </dl>
      </section>
      <aside className="card form-section"><h2 className="form-section-title">Operational footprint</h2><p className="form-section-desc">Historical counts only; no cost or profit data is exposed here.</p><div className="mt-4 grid grid-cols-2 gap-2"><div className="rounded-xl bg-[#fafcfb] p-3"><div className="flex items-center gap-2 text-slate-400"><Boxes size={14} /><span className="text-[9px]">Stock rows</span></div><div className="mt-2 text-[18px] font-semibold text-slate-700">{store._count.balances}</div></div><div className="rounded-xl bg-[#fafcfb] p-3"><div className="flex items-center gap-2 text-slate-400"><Users size={14} /><span className="text-[9px]">Assigned users</span></div><div className="mt-2 text-[18px] font-semibold text-slate-700">{store._count.userAccess}</div></div><div className="rounded-xl bg-[#fafcfb] p-3"><div className="flex items-center gap-2 text-slate-400"><ShoppingBag size={14} /><span className="text-[9px]">Purchases</span></div><div className="mt-2 text-[18px] font-semibold text-slate-700">{store._count.purchases}</div></div><div className="rounded-xl bg-[#fafcfb] p-3"><div className="flex items-center gap-2 text-slate-400"><ShoppingBag size={14} /><span className="text-[9px]">Orders</span></div><div className="mt-2 text-[18px] font-semibold text-slate-700">{store._count.orders}</div></div></div></aside>
    </div>
  </>;
}
