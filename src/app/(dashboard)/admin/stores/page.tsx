import Link from "next/link";
import { Building2, Plus } from "lucide-react";
import { PageHeader } from "@/components/shared/page-header";
import { SearchToolbar } from "@/components/shared/search-toolbar";
import { StatusBadge } from "@/components/shared/status-badge";
import { EmptyState } from "@/components/shared/empty-state";
import { getStores } from "@/features/stores/queries";
import { requirePermission } from "@/lib/auth/session";
import { hasPermission } from "@/lib/permissions/check";

export default async function StoresPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const actor = await requirePermission("stores.view");
  const params = await searchParams;
  const query = typeof params.q === "string" ? params.q : "";
  const stores = await getStores(actor, query);
  const canManage = hasPermission(actor, "stores.manage");
  return <>
    <PageHeader eyebrow="Administration" title="Stores & warehouses" description="Manage operating locations. Staff can access only stores assigned to their account." action={canManage ? <Link href="/admin/stores/new" className="button button-primary"><Plus size={15} />Add store</Link> : undefined} />
    <SearchToolbar placeholder="Search store name or code…" query={query}><span className="text-[11px] text-slate-400">{stores.length} locations</span></SearchToolbar>
    <div className="card overflow-hidden">
      {stores.length ? <div className="divide-y divide-slate-100">{stores.map((store) => <Link key={store.id} href={`/admin/stores/${store.id}`} className="flex min-h-[76px] items-center gap-3 px-4 py-3 hover:bg-slate-50/70 sm:px-5"><span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-[#f0f5f1] text-[#547760]"><Building2 size={17} /></span><span className="min-w-0 flex-1"><span className="block truncate text-[12px] font-semibold text-[#2a3d33]">{store.name}</span><span className="mt-1 block text-[10px] text-slate-400">{store.code} · {store.type === "WAREHOUSE" ? "Warehouse" : "Retail store"}</span></span><span className="hidden text-right sm:block"><span className="block text-[11px] font-semibold text-slate-600">{store._count.balances} stock rows</span><span className="mt-1 block text-[9px] text-slate-400">{store._count.userAccess} assigned users</span></span><StatusBadge status={store.status} /></Link>)}</div> : <EmptyState title={query ? "No matching locations" : "No stores configured"} description={query ? "Try another name or store code." : "Add the first business location before creating stock, purchases or orders. No sample stores are created."} icon={<Building2 size={18} />} action={canManage ? <Link href="/admin/stores/new" className="button button-primary"><Plus size={15} />Add store</Link> : undefined} />}
    </div>
  </>;
}
