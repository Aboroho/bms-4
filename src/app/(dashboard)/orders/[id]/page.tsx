import Link from "next/link";
import Decimal from "decimal.js";
import { notFound } from "next/navigation";
import { ArrowLeft, AlertTriangle, Boxes, CircleDollarSign, Clock3, ExternalLink, MapPin, Package, Phone, UserRound } from "lucide-react";
import { PageHeader } from "@/components/shared/page-header";
import { StatusBadge } from "@/components/shared/status-badge";
import { OrderActions } from "@/features/orders/components/order-actions";
import { requirePermission, assertStoreAccess } from "@/lib/auth/session";
import { prisma } from "@/lib/db";
import { formatBDT } from "@/lib/money";
import { formatDhakaDate } from "@/lib/dates";
import { calculateProfit, type ProfitLine } from "@/features/reports/profit";

export default async function OrderDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const actor = await requirePermission("orders.view");
  const { id } = await params;
  const canViewCosts = actor.isAdministrator || actor.permissions.has("costs.view");
  const canViewProfit = actor.isAdministrator || actor.permissions.has("reports.profit");
  const order = await prisma.order.findUnique({
    where: { id },
    include: {
      store: { select: { id: true, name: true, code: true } },
      lines: { orderBy: { id: "asc" } },
      warnings: { where: { isResolved: false }, orderBy: { createdAt: "asc" } },
      events: { orderBy: { receivedAt: "desc" }, take: 8, select: { provider: true, eventType: true, normalizedStatus: true, processingResult: true, receivedAt: true } },
      refunds: { orderBy: { refundedAt: "desc" }, select: { id: true, amount: true, method: true, reason: true, refundedAt: true, note: true } },
      paymentAssociations: { where: { active: true }, include: { payment: { select: { provider: true, paymentId: true, amount: true, state: true, paidAt: true } } } },
      originalExchangeLinks: { include: { exchangeOrder: { select: { id: true, number: true, status: true } }, originalLine: { select: { sku: true, productTitle: true } } } },
      newExchangeLinks: { include: { originalOrder: { select: { id: true, number: true, status: true } }, originalLine: { select: { sku: true, productTitle: true } } } },
    },
  });
  if (!order) notFound();
  assertStoreAccess(actor, order.storeId);
  const canConfirm = actor.isAdministrator || actor.permissions.has("orders.confirm");
  const canDispatch = actor.isAdministrator || actor.permissions.has("orders.dispatch");
  const refunded = order.refunds.reduce((sum, refund) => sum + Number(refund.amount.toString()), 0).toFixed(2);
  const costLines = order.lines.filter((line) => ["DISPATCHED", "DELIVERED", "RETURN_PROCESSING", "RETURNED", "DAMAGED", "EXCHANGE_PROCESSING", "EXCHANGED"].includes(line.status)).map((line) => ({
    status: line.status as ProfitLine["status"],
    wasDelivered: line.deliveredAt !== null,
    quantity: line.quantity,
    netSales: line.lineTotal.minus(line.orderDiscountAllocation ?? 0).toString(),
    unitCost: line.productCostSnapshot?.toString() ?? null,
    inspection: line.inspectionStatus === "PENDING" ? "PENDING" as const : line.inspectionStatus === "RESTOCKED" ? "RESTOCKED" as const : line.inspectionStatus === "DAMAGED" ? "DAMAGED" as const : "NOT_REQUIRED" as const,
  }));
  const profit = canViewProfit ? calculateProfit({
    lines: costLines,
    deliveryCharge: order.deliveryCharge.toString(),
    refunds: refunded,
    courierDeductions: null,
    settlementComplete: order.settlementStatus === "SETTLED",
  }) : null;
  const activity = await prisma.activityLog.findMany({ where: { recordId: order.id }, orderBy: { occurredAt: "desc" }, take: 12, select: { id: true, action: true, actorLabel: true, reason: true, occurredAt: true } });

  return <>
    <PageHeader eyebrow="Orders / Detail" title={order.number} description={`${formatDhakaDate(order.orderAt, true)} · ${order.store.name} · ${order.channel.replaceAll("_", " ")}`} action={<Link href="/orders" className="button button-secondary"><ArrowLeft size={15} />Back to orders</Link>} />
    {order.warnings.length ? <div className="mb-5 space-y-2">{order.warnings.map((warning) => <div key={warning.id} className="banner banner-warning"><AlertTriangle size={16} className="mt-0.5 shrink-0" /><div><strong>{warning.type.replaceAll("_", " ")}:</strong> {warning.message}</div></div>)}</div> : null}
    <div className="grid gap-4 xl:grid-cols-[minmax(0,1.5fr)_minmax(280px,.65fr)]">
      <div className="space-y-4">
        <section className="card p-5">
          <div className="flex flex-wrap items-start justify-between gap-3"><div><div className="text-[10px] uppercase tracking-wider text-slate-400">Workflow status</div><h2 className="mt-1 text-[16px] font-bold text-slate-700">Order overview</h2></div><div className="flex flex-wrap gap-2"><StatusBadge status={order.status} /><StatusBadge status={order.courierStatus} /><StatusBadge status={order.settlementStatus} /></div></div>
          <div className="mt-5 grid grid-cols-1 gap-3 sm:grid-cols-3"><div className="rounded-xl bg-slate-50 p-3"><div className="text-[9px] uppercase tracking-wide text-slate-400">Internal</div><div className="mt-2"><StatusBadge status={order.status} /></div></div><div className="rounded-xl bg-slate-50 p-3"><div className="text-[9px] uppercase tracking-wide text-slate-400">Courier</div><div className="mt-2"><StatusBadge status={order.courierStatus} /></div><div className="mt-2 text-[10px] text-slate-500">{order.courierProvider ?? "No courier assigned"}{order.consignmentId ? ` · ${order.consignmentId}` : ""}</div></div><div className="rounded-xl bg-slate-50 p-3"><div className="text-[9px] uppercase tracking-wide text-slate-400">Settlement</div><div className="mt-2"><StatusBadge status={order.settlementStatus} /></div><div className="mt-2 text-[10px] text-slate-500">{order.paymentAssociations[0]?.payment.paymentId ?? "No active payment match"}</div></div></div>
        </section>

        <section className="card overflow-hidden">
          <div className="card-heading"><div><h2 className="card-title">Items</h2><div className="card-subtitle">Product and pricing snapshots at order creation</div></div><Package size={17} className="text-slate-400" /></div>
          <div className="table-wrap"><table className="data-table min-w-[680px]"><thead><tr><th>Product / variant</th><th>SKU</th><th>Qty</th><th>Unit price</th><th>Line discount</th><th>Line total</th>{canViewCosts ? <th>Cost snapshot</th> : null}<th>Line state</th></tr></thead><tbody>{order.lines.map((line) => <tr key={line.id}><td><div className="cell-primary">{line.productTitle}</div><div className="cell-secondary">{line.variantLabel}</div></td><td>{line.sku}</td><td>{line.quantity}</td><td>{formatBDT(line.unitPrice.toString())}</td><td>{formatBDT(line.lineDiscountAmount.toString())}</td><td className="font-semibold">{formatBDT(line.lineTotal.toString())}</td>{canViewCosts ? <td>{line.productCostSnapshot ? formatBDT(line.productCostSnapshot.toString()) : <span className="text-amber-700">Unvalued</span>}</td> : null}<td><StatusBadge status={line.status} />{line.inspectionStatus === "PENDING" ? <div className="cell-secondary">Inspection pending</div> : null}</td></tr>)}</tbody></table></div>
        </section>

        <div className="grid gap-4 lg:grid-cols-2">
          <section className="card p-5"><div className="flex items-center gap-2 text-[12px] font-semibold text-slate-700"><UserRound size={15} />Customer &amp; delivery</div><div className="mt-4 text-[12px] font-semibold text-slate-700">{order.customerNameSnapshot ?? "Walk-in customer"}</div>{order.phoneSnapshot ? <div className="mt-2 flex items-center gap-2 text-[11px] text-slate-500"><Phone size={13} />{order.phoneSnapshot}{order.alternatePhoneSnapshot ? ` · ${order.alternatePhoneSnapshot}` : ""}</div> : null}{order.addressSnapshot ? <div className="mt-3 flex items-start gap-2 text-[11px] leading-5 text-slate-500"><MapPin size={13} className="mt-1 shrink-0" /><span>{order.addressSnapshot}{order.areaSnapshot ? `, ${order.areaSnapshot}` : ""}{order.districtSnapshot ? `, ${order.districtSnapshot}` : ""}</span></div> : <div className="mt-3 text-[11px] text-slate-400">No delivery address (in-store sale).</div>}{order.internalNote ? <div className="mt-4 rounded-lg bg-slate-50 p-3 text-[10px] leading-5 text-slate-500"><strong>Internal note:</strong> {order.internalNote}</div> : null}</section>
          <section className="card p-5"><div className="flex items-center gap-2 text-[12px] font-semibold text-slate-700"><CircleDollarSign size={15} />Financial summary</div><div className="mt-4 space-y-2.5 text-[11px]"><div className="flex justify-between text-slate-500"><span>Gross products</span><span>{formatBDT(order.grossProductAmount.toString())}</span></div><div className="flex justify-between text-slate-500"><span>Line discounts</span><span>−{formatBDT(order.lineDiscountTotal.toString())}</span></div><div className="flex justify-between text-slate-500"><span>Order discount</span><span>−{formatBDT(order.orderDiscountAmount.toString())}</span></div><div className="flex justify-between font-medium text-slate-700"><span>Net product amount</span><span>{formatBDT(order.netProductAmount.toString())}</span></div><div className="flex justify-between text-slate-500"><span>Delivery charge</span><span>{formatBDT(order.deliveryCharge.toString())}</span></div><div className="flex justify-between border-t border-slate-100 pt-3 text-[12px] font-bold text-[#174b3a]"><span>Customer collectable</span><span>{formatBDT(order.customerCollectable.toString())}</span></div>{order.channel === "IN_STORE" ? <div className="flex justify-between text-slate-500"><span>Amount paid at sale</span><span>{formatBDT(order.amountPaid?.toString() ?? "0")}</span></div> : null}<div className="flex justify-between text-slate-500"><span>Refunds recorded</span><span>−{formatBDT(refunded)}</span></div>{canViewCosts ? <div className="flex justify-between text-slate-500"><span>Product cost snapshots</span><span>{formatBDT(order.lines.reduce((sum, line) => sum.plus(line.productCostSnapshot ? line.productCostSnapshot.mul(line.quantity) : new Decimal(0)), new Decimal(0)).toString())}</span></div> : null}</div>
          {profit ? <div className={`mt-4 rounded-lg p-3 ${profit.provisional ? "bg-amber-50" : "bg-[#eff6f0]"}`}><div className="flex justify-between text-[11px] font-semibold text-slate-700"><span>Net profit / loss</span><span>{formatBDT(profit.netProfit.toString())}</span></div><div className={`mt-1 text-[9px] leading-4 ${profit.provisional ? "text-amber-800" : "text-emerald-700"}`}>{profit.provisional ? `Provisional / incomplete${profit.missingCostLines ? ` · ${profit.missingCostLines} missing cost snapshot(s)` : ""}${profit.unallocatedDeductions.gt(0) ? " · unallocated courier deductions" : ""}` : "Complete based on the available order data"}. Courier deductions are not provided or allocated to this order.</div></div> : null}</section>
        </div>

        {(order.originalExchangeLinks.length || order.newExchangeLinks.length) ? <section className="card p-5"><h2 className="card-title">Related exchanges</h2><div className="mt-3 space-y-2 text-[11px]">{order.originalExchangeLinks.map((link) => <div key={link.id} className="flex justify-between rounded-lg bg-slate-50 p-3"><span>Exchange for {link.originalLine.productTitle} × {link.quantity}</span><Link className="text-link" href={`/orders/${link.exchangeOrder.id}`}>{link.exchangeOrder.number} · {link.exchangeOrder.status}</Link></div>)}{order.newExchangeLinks.map((link) => <div key={link.id} className="flex justify-between rounded-lg bg-slate-50 p-3"><span>Linked to original item {link.originalLine.productTitle}</span><Link className="text-link" href={`/orders/${link.originalOrder.id}`}>{link.originalOrder.number} · {link.originalOrder.status}</Link></div>)}</div></section> : null}
        <section className="card overflow-hidden"><div className="card-heading"><div><h2 className="card-title">Activity history</h2><div className="card-subtitle">Immutable actions for this order</div></div><Clock3 size={16} className="text-slate-400" /></div>{activity.length ? <div className="divide-y divide-slate-100 px-5">{activity.map((item) => <div key={item.id} className="flex gap-3 py-3"><span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-[#77a285]" /><div className="flex-1"><div className="text-[11px] font-semibold text-slate-700">{item.action}</div><div className="mt-1 text-[10px] text-slate-400">{item.actorLabel} · {formatDhakaDate(item.occurredAt, true)}{item.reason ? ` · ${item.reason}` : ""}</div></div></div>)}</div> : <div className="p-5 text-[11px] text-slate-400">No activity has been recorded.</div>}</section>
      </div>
      <aside className="space-y-4 xl:sticky xl:top-[90px] xl:self-start">
        <section className="card p-5"><div className="flex items-center gap-2 text-[12px] font-semibold text-slate-700"><Clock3 size={15} />Workflow actions</div><div className="mt-4"><OrderActions orderId={order.id} status={order.status} canConfirm={canConfirm} canDispatch={canDispatch} /></div><div className="mt-4 border-t border-slate-100 pt-4"><div className="text-[10px] uppercase tracking-wide text-slate-400">Order timeline</div><div className="mt-3 space-y-3"><div className="flex gap-3"><span className="mt-1 h-2 w-2 rounded-full bg-[#6c9b78]" /><div><div className="text-[10px] font-semibold text-slate-600">Created</div><div className="mt-1 text-[9px] text-slate-400">{formatDhakaDate(order.createdAt, true)}</div></div></div>{order.status !== "PENDING" && order.status !== "PRE_ORDER" ? <div className="flex gap-3"><span className="mt-1 h-2 w-2 rounded-full bg-[#6c9b78]" /><div><div className="text-[10px] font-semibold text-slate-600">Current: {order.status.replaceAll("_", " ")}</div><div className="mt-1 text-[9px] text-slate-400">Last updated {formatDhakaDate(order.updatedAt, true)}</div></div></div> : null}</div></div></section>
        <section className="card p-5"><div className="text-[10px] uppercase tracking-wide text-slate-400">Courier &amp; tracking</div>{order.consignmentId ? <div className="mt-3 space-y-2 text-[11px]"><div className="flex justify-between"><span className="text-slate-400">Provider</span><span className="font-medium text-slate-600">{order.courierProvider ?? "—"}</span></div><div className="flex justify-between"><span className="text-slate-400">Consignment</span><span className="font-medium text-slate-600">{order.consignmentId}</span></div>{order.trackingCode ? <div className="flex justify-between"><span className="text-slate-400">Tracking</span><span className="font-medium text-slate-600">{order.trackingCode}</span></div> : null}{order.trackingUrl ? <a href={order.trackingUrl} target="_blank" rel="noreferrer" className="mt-2 inline-flex items-center gap-1 text-link">Open tracking <ExternalLink size={12} /></a> : null}</div> : <div className="mt-3 text-[11px] leading-5 text-slate-400">No consignment has been created. Courier API calls are only made when a provider is configured.</div>}</section>
        <section className="card p-5"><div className="flex items-center gap-2 text-[12px] font-semibold text-slate-700"><Boxes size={15} />Store &amp; channel</div><div className="mt-3 text-[11px] font-medium text-slate-600">{order.store.name}</div><div className="mt-1 text-[10px] text-slate-400">{order.store.code} · {order.channel.replaceAll("_", " ")}</div></section>
      </aside>
    </div>
  </>;
}
