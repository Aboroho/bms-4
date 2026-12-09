import Link from "next/link";
import { ArrowRight, Plus, Truck } from "lucide-react";
import { PageHeader } from "@/components/shared/page-header";
import { SearchToolbar } from "@/components/shared/search-toolbar";
import { StatusBadge } from "@/components/shared/status-badge";
import { EmptyState } from "@/components/shared/empty-state";
import { requireActor } from "@/lib/auth/session";
import { getSuppliers } from "@/features/suppliers/queries";

export default async function SuppliersPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const actor = await requireActor();
  const params = await searchParams;
  const query = typeof params.q === "string" ? params.q : "";
  const status = typeof params.status === "string" ? params.status : "ALL";
  const page = Number(params.page ?? "1") || 1;
  const data = await getSuppliers(actor, { query, status, page });
  const canManage = actor.isAdministrator || actor.permissions.has("suppliers.manage");
  return <>
    <PageHeader eyebrow="Purchasing" title="Suppliers" description="Maintain supplier contacts for planned purchases. Existing purchase records keep their supplier snapshots." action={canManage ? <Link href="/suppliers/new" className="button button-primary"><Plus size={15} />Add supplier</Link> : undefined} />
    <SearchToolbar placeholder="Search supplier, contact, phone or email…" query={query}>
      <form action="" className="flex items-center gap-2"><select className="select-field !w-auto !min-w-[128px]" name="status" defaultValue={status} aria-label="Filter supplier status"><option value="ALL">All statuses</option><option value="ACTIVE">Active</option><option value="INACTIVE">Inactive</option><option value="ARCHIVED">Archived</option></select><button type="submit" className="button button-secondary">Apply</button></form>
      <span className="text-[11px] text-slate-400">{data.count} suppliers</span>
    </SearchToolbar>
    <div className="card overflow-hidden">
      {data.rows.length ? <div className="divide-y divide-slate-100">
        {data.rows.map((supplier) => <Link key={supplier.id} href={`/suppliers/${supplier.id}`} className="flex min-h-[76px] items-center gap-3 px-4 py-3 transition hover:bg-slate-50/70 sm:px-5">
          <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-[#f0f5f1] text-[#547760]"><Truck size={17} /></span>
          <span className="min-w-0 flex-1"><span className="block truncate text-[12px] font-semibold text-[#2a3d33]">{supplier.name}</span><span className="mt-1 block truncate text-[10px] text-slate-400">{supplier.contactPerson ?? "No contact person"}{supplier.phone ? ` · ${supplier.phone}` : ""}{supplier.email ? ` · ${supplier.email}` : ""}</span></span>
          <span className="hidden text-right sm:block"><span className="block text-[11px] font-semibold text-slate-600">{supplier._count.purchases} purchases</span><span className="mt-1 block text-[9px] text-slate-400">linked history</span></span>
          <StatusBadge status={supplier.status} /><ArrowRight size={15} className="shrink-0 text-slate-400" />
        </Link>)}
      </div> : <EmptyState title={query ? "No suppliers found" : "No suppliers yet"} description={query ? "Try a different supplier name or contact detail." : "Add supplier records before creating purchases. No example supplier data is seeded."} icon={<Truck size={18} />} action={canManage ? <Link href="/suppliers/new" className="button button-primary"><Plus size={15} />Add supplier</Link> : undefined} />}
      {data.rows.length ? <div className="flex items-center justify-between border-t border-slate-100 px-4 py-3 text-[10px] text-slate-400"><span>Page {data.page} of {data.pageCount}</span><div className="flex gap-2">{data.page > 1 ? <Link href={`?q=${encodeURIComponent(query)}&status=${status}&page=${data.page - 1}`} className="button button-secondary !min-h-[34px] !px-3">Previous</Link> : null}{data.page < data.pageCount ? <Link href={`?q=${encodeURIComponent(query)}&status=${status}&page=${data.page + 1}`} className="button button-secondary !min-h-[34px] !px-3">Next</Link> : null}</div></div> : null}
    </div>
  </>;
}
