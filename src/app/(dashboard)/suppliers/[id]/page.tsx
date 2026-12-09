import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft, Edit3, Mail, MapPin, Phone, Truck, UserRound } from "lucide-react";
import { PageHeader } from "@/components/shared/page-header";
import { StatusBadge } from "@/components/shared/status-badge";
import { requireActor } from "@/lib/auth/session";
import { getSupplier } from "@/features/suppliers/queries";

export default async function SupplierDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const actor = await requireActor();
  const { id } = await params;
  const supplier = await getSupplier(actor, id);
  if (!supplier) notFound();
  const canManage = actor.isAdministrator || actor.permissions.has("suppliers.manage");
  return <>
    <PageHeader eyebrow="Purchasing / Suppliers" title={supplier.name} description="Supplier contact record and linked purchase count." action={<div className="flex gap-2"><Link href="/suppliers" className="button button-secondary"><ArrowLeft size={15} />List</Link>{canManage ? <Link href={`/suppliers/${supplier.id}/edit`} className="button button-primary"><Edit3 size={15} />Edit supplier</Link> : null}</div>} />
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1.4fr)_minmax(260px,.7fr)]">
      <section className="card form-section">
        <div className="flex items-center justify-between"><div><h2 className="form-section-title">Contact details</h2><p className="form-section-desc">Created {supplier.createdAt.toLocaleDateString("en-GB")}</p></div><StatusBadge status={supplier.status} /></div>
        <dl className="mt-5 grid gap-4 sm:grid-cols-2">
          <div className="flex gap-3"><UserRound size={16} className="mt-0.5 text-slate-400" /><div><dt className="field-label">Contact person</dt><dd className="text-[12px] font-medium text-slate-700">{supplier.contactPerson ?? "Not provided"}</dd></div></div>
          <div className="flex gap-3"><Phone size={16} className="mt-0.5 text-slate-400" /><div><dt className="field-label">Phone</dt><dd className="text-[12px] font-medium text-slate-700">{supplier.phone ?? "Not provided"}</dd></div></div>
          <div className="flex gap-3"><Mail size={16} className="mt-0.5 text-slate-400" /><div><dt className="field-label">Email</dt><dd className="text-[12px] font-medium text-slate-700">{supplier.email ?? "Not provided"}</dd></div></div>
          <div className="flex gap-3 sm:col-span-2"><MapPin size={16} className="mt-0.5 text-slate-400" /><div><dt className="field-label">Address</dt><dd className="whitespace-pre-wrap text-[12px] leading-5 text-slate-700">{supplier.address ?? "Not provided"}</dd></div></div>
        </dl>
        {supplier.note ? <div className="mt-5 rounded-xl bg-slate-50 p-4"><p className="field-label">Internal note</p><p className="whitespace-pre-wrap text-[12px] leading-5 text-slate-600">{supplier.note}</p></div> : null}
      </section>
      <aside className="card form-section">
        <h2 className="form-section-title">Purchase history</h2><p className="form-section-desc">Historical purchases retain their original supplier and contact snapshots.</p>
        <div className="mt-5 rounded-xl border border-slate-100 bg-[#fafcfb] p-4"><div className="flex items-center gap-3"><span className="grid h-9 w-9 place-items-center rounded-lg bg-white text-[#4c765c]"><Truck size={16} /></span><div><div className="text-[20px] font-semibold text-slate-700">{supplier._count.purchases}</div><div className="text-[10px] text-slate-400">linked purchase records</div></div></div></div>
        <p className="mt-4 text-[10px] leading-5 text-slate-400">Purchase-level details are available only through the purchases module and its store access rules.</p>
      </aside>
    </div>
  </>;
}
