import Link from "next/link";
import Decimal from "decimal.js";
import { notFound } from "next/navigation";
import { ArrowLeft, ArrowRight, CalendarDays, Plus, ReceiptText } from "lucide-react";
import { PageHeader } from "@/components/shared/page-header";
import { StatusBadge } from "@/components/shared/status-badge";
import { requirePermission, assertStoreAccess } from "@/lib/auth/session";
import { prisma } from "@/lib/db";
import { formatBDT } from "@/lib/money";
import { formatDhakaDate } from "@/lib/dates";

export default async function PurchaseDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const actor = await requirePermission("purchases.view");
  const { id } = await params;
  const canViewCosts = actor.isAdministrator || actor.permissions.has("costs.view");
  const purchase = await prisma.purchase.findUnique({
    where: { id },
    include: {
      supplier: { select: { id: true, name: true } },
      store: { select: { id: true, name: true } },
      lines: {
        orderBy: { productTitle: "asc" },
        include: {
          receiptLines: {
            orderBy: { receipt: { receivedAt: "desc" } },
            include: { receipt: { select: { id: true, receivedAt: true, store: { select: { name: true } }, receiver: { select: { name: true } } } } },
          },
        },
      },
      receipts: {
        orderBy: { receivedAt: "desc" },
        include: { store: { select: { name: true } }, receiver: { select: { name: true } }, lines: true },
      },
    },
  });
  if (!purchase) notFound();
  assertStoreAccess(actor, purchase.storeId);
  const canReceive = (actor.isAdministrator || actor.permissions.has("purchases.receive")) && canViewCosts && purchase.status !== "RECEIVED" && purchase.status !== "CANCELLED";
  const totalOrdered = purchase.lines.reduce((sum, line) => sum + line.quantityOrdered, 0);
  const totalReceived = purchase.lines.reduce((sum, line) => sum + line.quantityReceived, 0);
  const plannedTotal = purchase.lines.reduce((sum, line) => sum.plus(line.plannedUnitCost ? line.plannedUnitCost.mul(line.quantityOrdered) : new Decimal(0)), new Decimal(0));
  return <>
    <PageHeader eyebrow="Purchasing / Detail" title={purchase.number} description={`${formatDhakaDate(purchase.purchasedAt)} · ${purchase.supplierNameSnapshot} · ${purchase.store.name}`} action={<Link href="/purchases" className="button button-secondary"><ArrowLeft size={15} />Purchases</Link>} />
    <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
      <div className="card p-4"><div className="text-[10px] text-slate-400">Supplier snapshot</div><div className="mt-2 text-[12px] font-semibold">{purchase.supplierNameSnapshot}</div><div className="mt-1 text-[10px] text-slate-400">{purchase.supplierPhoneSnapshot ?? "No phone recorded"}</div></div>
      <div className="card p-4"><div className="text-[10px] text-slate-400">Purchase date</div><div className="mt-2 flex items-center gap-2 text-[12px] font-semibold"><CalendarDays size={14} />{formatDhakaDate(purchase.purchasedAt)}</div><div className="mt-1 text-[10px] text-slate-400">Invoice {purchase.invoiceNumber ?? "—"}</div></div>
      <div className="card p-4"><div className="text-[10px] text-slate-400">Ordered / received</div><div className="mt-2 text-[19px] font-bold">{totalOrdered} / {totalReceived}</div><div className="mt-1 text-[10px] text-slate-400">{Math.max(0, totalOrdered - totalReceived)} remaining · over-received quantities are tracked</div></div>
      <div className="card p-4"><div className="text-[10px] text-slate-400">Status</div><div className="mt-2"><StatusBadge status={purchase.status} /></div>{canReceive ? <Link href={`/purchases/${purchase.id}/receive`} className="mt-3 inline-flex items-center gap-1 text-link">Receive stock <ArrowRight size={12} /></Link> : null}</div>
    </div>
    {purchase.note ? <div className="banner mt-4">Purchase note: {purchase.note}</div> : null}
    <section className="card mt-4 overflow-hidden">
      <div className="card-heading"><div><h2 className="card-title">Purchase lines</h2><div className="card-subtitle">Planned cost and received quantities are kept separate from catalogue current cost.</div></div>{canReceive ? <Link href={`/purchases/${purchase.id}/receive`} className="button button-primary !min-h-[36px]"><Plus size={14} />Receive stock</Link> : null}</div>
      <div className="table-wrap"><table className="data-table min-w-[750px]"><thead><tr><th>Product / variant</th><th>SKU</th><th>Ordered</th><th>Received</th><th>Remaining</th>{canViewCosts ? <><th>Planned unit cost</th><th>Last actual unit cost</th></> : null}</tr></thead><tbody>
        {purchase.lines.map((line) => { const latestReceipt = line.receiptLines[0]; return <tr key={line.id}><td><div className="cell-primary">{line.productTitle}</div><div className="cell-secondary">{line.variantLabel}</div></td><td>{line.sku}</td><td>{line.quantityOrdered}</td><td>{line.quantityReceived}</td><td>{Math.max(0, line.quantityOrdered - line.quantityReceived)}</td>{canViewCosts ? <><td>{line.plannedUnitCost ? formatBDT(line.plannedUnitCost.toString()) : <span className="text-amber-700">Not set</span>}</td><td>{latestReceipt ? formatBDT(latestReceipt.actualUnitCost.toString()) : "—"}</td></> : null}</tr>; })}
      </tbody></table></div>
      {canViewCosts ? <div className="flex justify-end border-t border-slate-100 px-5 py-3 text-[11px] text-slate-500">Planned total <strong className="ml-2 text-slate-700">{formatBDT(plannedTotal.toString())}</strong>{purchase.lines.some((line) => line.plannedUnitCost === null) ? <span className="ml-2 text-amber-700">excluding lines without planned cost</span> : null}</div> : null}
    </section>
    <section className="card mt-4 overflow-hidden"><div className="card-heading"><div><h2 className="card-title">Receiving history</h2><div className="card-subtitle">Immutable receipt batches; actual unit costs never rewrite current product cost.</div></div><ReceiptText size={16} className="text-slate-400" /></div>
      {purchase.receipts.length ? <div className="divide-y divide-slate-100">{purchase.receipts.map((receipt) => <details key={receipt.id} className="group"><summary className="flex cursor-pointer list-none items-center gap-3 px-5 py-4"><div className="flex-1"><div className="text-[12px] font-semibold text-slate-700">Received at {receipt.store.name}</div><div className="mt-1 text-[10px] text-slate-400">{formatDhakaDate(receipt.receivedAt, true)} · {receipt.receiver.name} · {receipt.lines.reduce((sum, line) => sum + line.quantity, 0)} units</div></div><ArrowRight size={14} className="text-slate-400 transition group-open:rotate-90" /></summary><div className="overflow-x-auto bg-slate-50 px-5 pb-4"><table className="data-table min-w-[520px] bg-white"><thead><tr><th>Variant</th><th>Quantity</th>{canViewCosts ? <><th>Actual unit cost</th><th>Receipt total</th></> : null}</tr></thead><tbody>{receipt.lines.map((line) => { const purchaseLine = purchase.lines.find((item) => item.id === line.purchaseLineId); return <tr key={line.id}><td>{purchaseLine?.productTitle} · {purchaseLine?.sku}</td><td>{line.quantity}</td>{canViewCosts ? <><td>{formatBDT(line.actualUnitCost.toString())}</td><td>{formatBDT(line.lineTotal.toString())}</td></> : null}</tr>; })}</tbody></table></div></details>)}</div> : <div className="p-7 text-center text-[11px] text-slate-400">No stock has been received for this purchase.</div>}
    </section>
  </>;
}
