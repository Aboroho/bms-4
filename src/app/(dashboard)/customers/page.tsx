import Link from "next/link";
import { ArrowRight, Plus, UserRound } from "lucide-react";
import { PageHeader } from "@/components/shared/page-header";
import { SearchToolbar } from "@/components/shared/search-toolbar";
import { StatusBadge } from "@/components/shared/status-badge";
import { EmptyState } from "@/components/shared/empty-state";
import { requirePermission } from "@/lib/auth/session";
import { getActorAndStore } from "@/lib/stores/actor-context";
import { getCustomers } from "@/features/customers/queries";

export default async function CustomersPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const actor = await requirePermission("customers.view");
  const { store } = await getActorAndStore();
  const params = await searchParams;
  const query = typeof params.q === "string" ? params.q : "";
  const status = typeof params.status === "string" ? params.status : "ALL";
  const page = Number(params.page ?? "1") || 1;
  const data = await getCustomers(actor, store.selectedStoreId, { query, status, page });
  const canCreate = actor.isAdministrator || actor.permissions.has("customers.create");
  return <>
    <PageHeader eyebrow="People" title="Customers" description={`Customer directory${store.selectedStoreId ? ` · ${store.selectedStoreName}` : " · accessible stores"}. Records are matched by normalized phone, never merged automatically.`} action={canCreate ? <Link href="/customers/new" className="button button-primary"><Plus size={15} />Add customer</Link> : undefined} />
    <SearchToolbar placeholder="Search name or phone number…" query={query}>
      <form action="" className="flex items-center gap-2"><select name="status" defaultValue={status} className="select-field !w-auto !min-w-[128px]" aria-label="Filter customer status"><option value="ALL">All statuses</option><option value="ACTIVE">Active</option><option value="INACTIVE">Inactive</option><option value="ARCHIVED">Archived</option></select><button type="submit" className="button button-secondary">Apply</button></form>
      <span className="text-[11px] text-slate-400">{data.count} customers</span>
    </SearchToolbar>
    <div className="card overflow-hidden">
      {data.rows.length ? <div className="divide-y divide-slate-100">
        {data.rows.map((customer) => <Link key={customer.id} href={`/customers/${customer.id}`} className="flex min-h-[72px] items-center gap-3 px-4 py-3 hover:bg-slate-50/70 sm:px-5">
          <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-[#f0f5f1] text-[#547760]"><UserRound size={17} /></span>
          <span className="min-w-0 flex-1"><span className="block truncate text-[12px] font-semibold text-[#2a3d33]">{customer.name}</span><span className="mt-1 block truncate text-[10px] text-slate-400">{customer.phone ?? "No primary phone"}{customer.alternatePhone ? ` · Alt: ${customer.alternatePhone}` : ""} · {customer.homeStore?.name ?? "No home store"}</span></span>
          <span className="hidden text-right sm:block"><span className="block text-[11px] font-semibold text-slate-600">{customer._count.orders} orders</span><span className="mt-1 block text-[9px] text-slate-400">in current scope</span></span>
          <StatusBadge status={customer.status} /><ArrowRight size={15} className="shrink-0 text-slate-400" />
        </Link>)}
      </div> : <EmptyState title={query ? "No customers found" : "No customer records yet"} description={query ? "Try another name or phone number." : "Customers created with orders appear here. You can also add a profile without creating an order."} icon={<UserRound size={18} />} action={canCreate ? <Link href="/customers/new" className="button button-primary"><Plus size={15} />Add customer</Link> : undefined} />}
      {data.rows.length ? <div className="flex items-center justify-between border-t border-slate-100 px-4 py-3 text-[10px] text-slate-400"><span>Page {data.page} of {data.pageCount}</span><div className="flex gap-2">{data.page > 1 ? <Link href={`?q=${encodeURIComponent(query)}&status=${status}&page=${data.page - 1}`} className="button button-secondary !min-h-[34px] !px-3">Previous</Link> : null}{data.page < data.pageCount ? <Link href={`?q=${encodeURIComponent(query)}&status=${status}&page=${data.page + 1}`} className="button button-secondary !min-h-[34px] !px-3">Next</Link> : null}</div></div> : null}
    </div>
  </>;
}
