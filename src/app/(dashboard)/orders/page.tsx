import Link from "next/link";
import { ArrowRight, Plus, ShoppingCart } from "lucide-react";
import { PageHeader } from "@/components/shared/page-header";
import { SearchToolbar } from "@/components/shared/search-toolbar";
import { StatusBadge } from "@/components/shared/status-badge";
import { EmptyState } from "@/components/shared/empty-state";
import { requirePermission } from "@/lib/auth/session";
import { getStoreContext } from "@/lib/stores/context";
import { getOrders } from "@/features/orders/queries";
import { formatBDT } from "@/lib/money";
import { formatDhakaDate } from "@/lib/dates";

const QUICK_FILTERS = ["ALL", "PENDING", "PRE_ORDER", "ON_HOLD", "CONFIRMED", "READY_TO_DISPATCH", "DISPATCHED", "DELIVERED", "CANCELLED"] as const;

export default async function OrdersPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const actor = await requirePermission("orders.view");
  const store = await getStoreContext(actor);
  const params = await searchParams;
  const query = typeof params.q === "string" ? params.q : "";
  const status = typeof params.status === "string" ? params.status : "ALL";
  const page = Number(params.page ?? "1") || 1;
  const data = await getOrders(actor, store.selectedStoreId, { query, status, page });
  const canCreate = actor.isAdministrator || actor.permissions.has("orders.create");
  return <>
    <PageHeader eyebrow="Sales operations" title="Orders" description="Manage internal workflow, courier updates and settlement as separate status dimensions." action={canCreate ? <Link href="/orders/new" className="button button-primary"><Plus size={16} />Create order</Link> : undefined} />
    <div className="grid grid-cols-2 gap-3 lg:grid-cols-4"><div className="card p-4"><div className="text-[10px] text-slate-400">Orders shown</div><div className="mt-2 text-[21px] font-bold text-slate-700">{data.count}</div><div className="mt-1 text-[10px] text-slate-400">Filtered list</div></div><div className="card p-4"><div className="text-[10px] text-slate-400">Pending</div><div className="mt-2 text-[21px] font-bold text-amber-700">{data.statuses.PENDING ?? 0}</div><div className="mt-1 text-[10px] text-slate-400">Awaiting confirmation</div></div><div className="card p-4"><div className="text-[10px] text-slate-400">Pre-orders</div><div className="mt-2 text-[21px] font-bold text-violet-700">{data.statuses.PRE_ORDER ?? 0}</div><div className="mt-1 text-[10px] text-slate-400">Stock shortfall needs review</div></div><div className="card p-4"><div className="text-[10px] text-slate-400">Ready to dispatch</div><div className="mt-2 text-[21px] font-bold text-emerald-700">{data.statuses.READY_TO_DISPATCH ?? 0}</div><div className="mt-1 text-[10px] text-slate-400">Courier handoff pending</div></div></div>
    <div className="mt-5 flex flex-wrap gap-2">{QUICK_FILTERS.map((item) => <Link key={item} href={`?status=${item}&q=${encodeURIComponent(query)}`} className={`rounded-full border px-3 py-1.5 text-[10px] font-semibold transition ${status === item ? "border-[#c9e2d2] bg-[#eaf5ed] text-[#316548]" : "border-slate-200 bg-white text-slate-500 hover:bg-slate-50"}`}>{item === "ALL" ? "All" : item.replaceAll("_", " ").toLowerCase().replace(/(^|\s)\S/g, (v) => v.toUpperCase())} <span className="ml-1 opacity-60">{item === "ALL" ? "" : data.statuses[item] ?? 0}</span></Link>)}</div>
    <div className="mt-4"><SearchToolbar placeholder="Order number, customer, phone or consignment…" query={query}><span className="text-[11px] text-slate-400">Store: {store.selectedStoreName}</span></SearchToolbar></div>
    <div className="card overflow-hidden">
      {data.rows.length ? <div className="table-wrap"><table className="data-table min-w-[1060px]"><thead><tr><th>Order</th><th>Date</th><th>Customer</th><th>Channel / store</th><th>Collectable</th><th>Internal status</th><th>Courier status</th><th>Settlement</th><th>Warnings</th><th /></tr></thead><tbody>
        {data.rows.map((order) => <tr key={order.id} className="cursor-pointer" onClick={undefined}><td><Link href={`/orders/${order.id}`} className="cell-primary hover:text-[#33734f]">{order.number}</Link><div className="cell-secondary">{order._count.lines} line{order._count.lines === 1 ? "" : "s"}</div></td><td>{formatDhakaDate(order.orderAt)}</td><td><div className="cell-primary">{order.customerNameSnapshot ?? "Walk-in customer"}</div><div className="cell-secondary">{order.phoneSnapshot ?? "No phone"}</div></td><td><div className="cell-primary">{order.channel.replaceAll("_", " ")}</div><div className="cell-secondary">{order.store.name}</div></td><td className="font-semibold">{formatBDT(order.customerCollectable)}</td><td><StatusBadge status={order.status} /></td><td><StatusBadge status={order.courierStatus} /></td><td><StatusBadge status={order.settlementStatus} /></td><td><div className="flex max-w-[175px] flex-wrap gap-1">{order.courierSyncRequired ? <span className="rounded-full bg-rose-50 px-2 py-1 text-[9px] font-semibold text-rose-700">Courier sync</span> : null}{order.lineResolutionNeeded ? <span className="rounded-full bg-amber-50 px-2 py-1 text-[9px] font-semibold text-amber-700">Resolve lines</span> : null}{!order.exchangedGoodsReceived ? <span className="rounded-full bg-violet-50 px-2 py-1 text-[9px] font-semibold text-violet-700">Exchange goods</span> : null}{!order.courierSyncRequired && !order.lineResolutionNeeded && order.exchangedGoodsReceived ? <span className="text-slate-300">—</span> : null}</div></td><td><Link href={`/orders/${order.id}`} className="grid h-8 w-8 place-items-center rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-700" aria-label={`Open ${order.number}`}><ArrowRight size={15} /></Link></td></tr>)}
      </tbody></table></div> : <EmptyState title={query ? "No orders match this search" : "No orders yet"} description={query ? "Try another order number, customer or phone." : "Create an online or in-store order to begin. Stock is revalidated on the server before any reservation or deduction."} action={canCreate ? <Link href="/orders/new" className="button button-primary"><Plus size={15} />Create order</Link> : undefined} icon={<ShoppingCart size={18} />} />}
    </div>
  </>;
}
