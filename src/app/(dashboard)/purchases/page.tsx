import Link from "next/link";
import { ArrowRight, PackagePlus, Plus } from "lucide-react";
import { PageHeader } from "@/components/shared/page-header";
import { SearchToolbar } from "@/components/shared/search-toolbar";
import { StatusBadge } from "@/components/shared/status-badge";
import { EmptyState } from "@/components/shared/empty-state";
import { Table } from "@/components/shared/table";
import { getPurchases } from "@/features/purchasing/queries";
import { requirePermission } from "@/lib/auth/session";
import { getStoreContext } from "@/lib/stores/context";
import { formatBDT } from "@/lib/money";
import { formatDhakaDate } from "@/lib/dates";

export default async function PurchasesPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const actor = await requirePermission("purchases.view");
  const store = await getStoreContext(actor);
  const params = await searchParams;
  const query = typeof params.q === "string" ? params.q : "";
  const data = await getPurchases(actor, store.selectedStoreId, query);
  const canCreate = actor.isAdministrator || actor.permissions.has("purchases.create");
  const canViewCosts = actor.isAdministrator || actor.permissions.has("costs.view");
  return <>
    <PageHeader eyebrow="Purchasing" title="Purchases" description="Track supplier commitments separately from stock received and actual receipt costs." action={canCreate ? <Link href="/purchases/new" className="button button-primary"><Plus size={16} />Add purchase</Link> : undefined} />
    <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4"><div className="card p-4"><div className="text-[10px] text-slate-400">Purchase records</div><div className="mt-2 text-[20px] font-bold">{data.count}</div></div><div className="card p-4"><div className="text-[10px] text-slate-400">Pending</div><div className="mt-2 text-[20px] font-bold text-amber-700">{data.rows.filter((p) => p.status === "PENDING").length}</div></div><div className="card p-4"><div className="text-[10px] text-slate-400">Partially received</div><div className="mt-2 text-[20px] font-bold text-violet-700">{data.rows.filter((p) => p.status === "PARTIALLY_RECEIVED").length}</div></div><div className="card p-4"><div className="text-[10px] text-slate-400">Stock received</div><div className="mt-2 text-[20px] font-bold text-emerald-700">{data.rows.reduce((sum, item) => sum + item.quantityReceived, 0).toLocaleString("en-BD")}</div></div></div>
    <SearchToolbar placeholder="Purchase number, supplier or invoice…" query={query}><span className="text-[11px] text-slate-400">Newest first</span></SearchToolbar>
    <Table headers={["Purchase", "Supplier", "Date", "Receiving store", "Ordered / received", ...(canViewCosts ? ["Planned value"] : []), "Status", ""]} empty={data.rows.length ? undefined : <EmptyState title={query ? "No purchases found" : "No purchases yet"} description="Create a purchase order first. Stock only changes when an actual receipt is confirmed." icon={<PackagePlus size={19} />} action={canCreate ? <Link href="/purchases/new" className="button button-primary"><Plus size={15} />Add purchase</Link> : undefined} />}>
      {data.rows.map((purchase) => <tr key={purchase.id}><td><Link href={`/purchases/${purchase.id}`} className="cell-primary hover:text-[#33734f]">{purchase.number}</Link><div className="cell-secondary">{purchase.quantityOrdered} units ordered</div></td><td>{purchase.supplierName}</td><td>{formatDhakaDate(purchase.purchasedAt)}</td><td>{purchase.storeName}</td><td>{purchase.quantityOrdered} / {purchase.quantityReceived}</td>{canViewCosts ? <td>{formatBDT(purchase.plannedValue.toFixed(2))}{purchase.hasMissingPlannedCost ? <div className="cell-secondary text-amber-700">Incomplete planned cost</div> : null}</td> : null}<td><StatusBadge status={purchase.status} /></td><td><Link href={`/purchases/${purchase.id}`} className="text-link">Details <ArrowRight size={12} className="inline" /></Link></td></tr>)}
    </Table>
  </>;
}
