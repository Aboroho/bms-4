import Link from "next/link";
import { AlertTriangle, ArrowDownRight, ArrowRight, Boxes, CircleDollarSign, Clock3, Package, ShoppingBag, ShoppingCart } from "lucide-react";
import { StatCard } from "@/components/shared/stat-card";
import { StatusBadge } from "@/components/shared/status-badge";
import { EmptyState } from "@/components/shared/empty-state";
import { getOverviewData } from "@/features/overview/queries";
import { getActorAndStore } from "@/lib/stores/actor-context";
import { formatDhakaDate } from "@/lib/dates";

export default async function OverviewPage() {
  const { actor, store } = await getActorAndStore();
  const data = await getOverviewData(actor, store.selectedStoreId);
  const firstName = actor.name.split(/\s+/)[0];
  const maxDaily = Math.max(1, ...data.dailyOrders.map(({ value }) => value));
  const alerts = [
    ...(data.inventory.negativeStock ? [{ title: `${data.inventory.negativeStock} variants have negative stock`, href: "/inventory", tone: "error" as const }] : []),
    ...(data.unresolvedWarnings ? [{ title: `${data.unresolvedWarnings} order warnings need attention`, href: "/orders", tone: "warning" as const }] : []),
    ...(data.inventory.lowStock ? [{ title: `${data.inventory.lowStock} variants are low on available stock`, href: "/inventory", tone: "warning" as const }] : []),
    ...(data.inventory.pendingInspection ? [{ title: `${data.inventory.pendingInspection} units are awaiting inspection`, href: "/inventory", tone: "warning" as const }] : []),
    ...(data.pendingPurchases ? [{ title: `${data.pendingPurchases} purchase orders are awaiting receipt`, href: "/purchases", tone: "neutral" as const }] : []),
    ...(data.transfersAwaitingReceipt ? [{ title: `${data.transfersAwaitingReceipt} transfers are in transit`, href: "/transfers", tone: "neutral" as const }] : []),
  ];
  return <>
    <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
      <div><div className="page-eyebrow">{formatDhakaDate(new Date(), true)} · {store.selectedStoreName}</div><h1 className="page-title">Good day, {firstName}</h1><p className="page-description">Here’s the operational pulse across your selected stores.</p></div>
      <div className="flex gap-2"><Link href="/orders" className="button button-secondary"><ShoppingCart size={15} />Orders</Link>{actor.isAdministrator || actor.permissions.has("orders.create") ? <Link href="/orders/new" className="button button-primary"><ShoppingBag size={15} />New order</Link> : null}</div>
    </div>
    <div className="stat-grid">
      <StatCard label="Realised net sales today" value={data.netSalesToday} footnote="Delivered line sales + billed delivery charge" icon={<CircleDollarSign size={17} />} />
      <StatCard label="Orders placed today" value={data.ordersToday.toLocaleString("en-BD")} footnote="Based on order creation date" icon={<ShoppingCart size={17} />} tone="blue" />
      <StatCard label="Open order backlog" value={data.openOrders.toLocaleString("en-BD")} footnote="Pending through Ready to Dispatch" icon={<Clock3 size={17} />} tone="gold" />
      <StatCard label="Available stock" value={data.inventory.available.toLocaleString("en-BD")} footnote={`${data.inventory.onHand.toLocaleString("en-BD")} on-hand · ${data.inventory.reserved.toLocaleString("en-BD")} reserved`} icon={<Boxes size={17} />} />
    </div>
    <div className="section-grid">
      <section className="card overflow-hidden">
        <div className="card-heading"><div><h2 className="card-title">Orders created</h2><div className="card-subtitle">Daily order volume · last 7 business days</div></div><Link href="/orders" className="text-link">View orders <ArrowRight size={13} className="inline" /></Link></div>
        {data.dailyOrders.every(({ value }) => value === 0) ? <EmptyState title="No order activity yet" description="Order volume will appear once orders are entered." icon={<ShoppingCart size={18} />} /> : <div className="px-5 pb-5 pt-2"><div className="flex h-[190px] items-end justify-between gap-3 border-b border-slate-100 pb-0">{data.dailyOrders.map((day, index) => <div key={`${day.date}-${index}`} className="flex h-full flex-1 flex-col items-center justify-end gap-2"><span className="text-[9px] font-semibold text-slate-400">{day.value || ""}</span><div className="w-full max-w-[42px] rounded-t-md bg-gradient-to-t from-[#2f7652] to-[#9cc8a6] transition-all" style={{ height: `${Math.max(day.value ? 12 : 3, (day.value / maxDaily) * 125)}px`, opacity: day.value ? 1 : .25 }} /><span className="relative top-5 text-[9px] text-slate-400">{day.date}</span></div>)}</div><div className="mt-8 flex items-center gap-2 text-[10px] text-slate-400"><span className="h-2 w-2 rounded-full bg-[#568d66]" />Order creation date · Asia/Dhaka</div></div>}
      </section>
      <section className="card overflow-hidden">
        <div className="card-heading"><div><h2 className="card-title">Needs attention</h2><div className="card-subtitle">Conditions remain until the underlying issue is resolved</div></div><AlertTriangle size={16} className="text-amber-600" /></div>
        {alerts.length ? <div className="divide-y divide-slate-100 px-4">{alerts.slice(0, 6).map((alert, index) => <Link key={`${alert.title}-${index}`} href={alert.href} className="flex min-h-[52px] items-center gap-3 py-2.5"><span className={`grid h-7 w-7 shrink-0 place-items-center rounded-lg ${alert.tone === "error" ? "bg-rose-50 text-rose-600" : alert.tone === "warning" ? "bg-amber-50 text-amber-700" : "bg-slate-100 text-slate-500"}`}>{alert.tone === "error" ? <ArrowDownRight size={15} /> : <AlertTriangle size={14} />}</span><span className="flex-1 text-[11px] font-medium text-slate-600">{alert.title}</span><ArrowRight size={14} className="text-slate-300" /></Link>)}</div> : <EmptyState title="All clear for now" description="No stock or workflow alerts are currently outstanding." icon={<Package size={18} />} />}
      </section>
    </div>
    <div className="section-grid">
      <section className="card overflow-hidden">
        <div className="card-heading"><div><h2 className="card-title">Recent orders</h2><div className="card-subtitle">Newest first · {store.selectedStoreName}</div></div><Link href="/orders" className="text-link">All orders <ArrowRight size={13} className="inline" /></Link></div>
        {data.recentOrders.length ? <div className="table-wrap"><table className="data-table"><thead><tr><th>Order</th><th>Customer</th><th>Collectable</th><th>Status</th><th>Date</th></tr></thead><tbody>{data.recentOrders.map((order) => <tr key={order.id}><td><Link href={`/orders/${order.id}`} className="cell-primary hover:text-[#33734f]">{order.number}</Link><div className="cell-secondary">{order.channel.replaceAll("_", " ")}</div></td><td><div className="cell-primary">{order.customerNameSnapshot ?? "Walk-in customer"}</div><div className="cell-secondary">{order.store.name}</div></td><td className="font-semibold">{order.customerCollectable}</td><td><StatusBadge status={order.status} /></td><td>{formatDhakaDate(order.orderAt)}</td></tr>)}</tbody></table></div> : <EmptyState title="No orders found" description="Newly created orders will appear here." action={actor.isAdministrator || actor.permissions.has("orders.create") ? <Link href="/orders/new" className="text-link">Create an order <ArrowRight size={13} className="inline" /></Link> : undefined} />}
      </section>
      <section className="card overflow-hidden">
        <div className="card-heading"><div><h2 className="card-title">Stock snapshot</h2><div className="card-subtitle">Operational stock buckets · available excludes reserved</div></div><Link href="/inventory" className="text-link">Inventory <ArrowRight size={13} className="inline" /></Link></div>
        <div className="space-y-4 px-5 pb-5 pt-3">
          {[{ label: "On-hand", value: data.inventory.onHand, color: "#407b54" }, { label: "Reserved", value: data.inventory.reserved, color: "#7a83a9" }, { label: "Pending inspection", value: data.inventory.pendingInspection, color: "#c8903e" }, { label: "Damaged", value: data.inventory.damaged, color: "#b75c4b" }, { label: "In transit", value: data.inventory.inTransit, color: "#5892a5" }].map((item) => <div key={item.label}><div className="mb-1.5 flex justify-between text-[10px]"><span className="text-slate-500">{item.label}</span><strong className="text-slate-700">{item.value.toLocaleString("en-BD")}</strong></div><div className="h-1.5 overflow-hidden rounded-full bg-slate-100"><div className="h-full rounded-full" style={{ width: `${item.value ? Math.max(5, Math.min(100, (item.value / Math.max(1, data.inventory.onHand)) * 100)) : 0}%`, backgroundColor: item.color }} /></div></div>)}
          {data.inventory.valuation ? <div className="mt-2 border-t border-slate-100 pt-3"><div className="flex justify-between text-[10px] text-slate-500"><span>Estimated on-hand valuation</span><strong className="text-slate-700">{data.inventory.valuation}</strong></div><div className="mt-1 text-[9px] leading-4 text-slate-400">On-hand × manually maintained current cost. Pending inspection, damaged and in-transit units are excluded.</div></div> : null}
        </div>
      </section>
    </div>
  </>;
}
