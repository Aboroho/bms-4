"use client";

import { useMemo, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft, Check, LoaderCircle } from "lucide-react";
import Decimal from "decimal.js";
import { receivePurchaseAction } from "@/features/purchasing/actions";
import { formatBDT, money } from "@/lib/money";

type ReceiveLine = { purchaseLineId: string; sku: string; productTitle: string; variantLabel: string; quantityOrdered: number; quantityReceived: number; plannedUnitCost: string | null };
type Store = { id: string; name: string };
function localDate(): string { return new Date(Date.now() - new Date().getTimezoneOffset() * 60_000).toISOString().slice(0, 10); }

export function ReceiveForm({ purchaseId, purchaseNumber, lines, stores, defaultStoreId, canOverReceive }: { purchaseId: string; purchaseNumber: string; lines: ReceiveLine[]; stores: Store[]; defaultStoreId: string; canOverReceive: boolean }) {
  const router = useRouter();
  const [storeId, setStoreId] = useState(defaultStoreId || stores[0]?.id || "");
  const [receivedAt, setReceivedAt] = useState(localDate());
  const [note, setNote] = useState("");
  const [overReceive, setOverReceive] = useState(false);
  const [overReceiveReason, setOverReceiveReason] = useState("");
  const [message, setMessage] = useState("");
  const [busy, startTransition] = useTransition();
  const [quantities, setQuantities] = useState<Record<string, number>>({});
  const [costs, setCosts] = useState<Record<string, string>>(() => Object.fromEntries(lines.map((line) => [line.purchaseLineId, line.plannedUnitCost ?? ""])));
  const remaining = (line: ReceiveLine) => Math.max(0, line.quantityOrdered - line.quantityReceived);
  const totalQuantity = lines.reduce((sum, line) => sum + (quantities[line.purchaseLineId] ?? 0), 0);
  const preview = useMemo(() => {
    let total = new Decimal(0); let missing = false;
    for (const line of lines) {
      const quantity = quantities[line.purchaseLineId] ?? 0;
      const cost = costs[line.purchaseLineId];
      if (quantity > 0 && cost) total = total.plus(money(cost).mul(quantity));
      else if (quantity > 0) missing = true;
    }
    return { total: money(total), missing };
  }, [lines, quantities, costs]);

  function setAllRemaining() { setQuantities(Object.fromEntries(lines.map((line) => [line.purchaseLineId, remaining(line)]))); }
  function clearQuantities() { setQuantities({}); }
  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault(); setMessage("");
    startTransition(async () => {
      const result = await receivePurchaseAction({
        purchaseId, storeId, receivedAt: new Date(`${receivedAt}T00:00:00+06:00`).toISOString(), note, overReceive, overReceiveReason,
        idempotencyKey: crypto.randomUUID(), lines: lines.map((line) => ({ purchaseLineId: line.purchaseLineId, quantity: quantities[line.purchaseLineId] ?? 0, actualUnitCost: costs[line.purchaseLineId] ?? "" })),
      });
      setMessage(result.message);
      if (result.ok) { router.push(`/purchases/${purchaseId}`); router.refresh(); }
    });
  }
  return <form onSubmit={submit} className="space-y-4">
    <section className="card form-section"><h2 className="form-section-title">Receipt information</h2><p className="form-section-desc">Receipt cost is immutable on the receiving batch and never updates current product cost.</p><div className="form-grid"><div><label className="field-label" htmlFor="store">Receiving store</label><select id="store" className="select-field" value={storeId} onChange={(e) => setStoreId(e.target.value)} required>{stores.map((store) => <option key={store.id} value={store.id}>{store.name}</option>)}</select></div><div><label className="field-label" htmlFor="date">Receiving date</label><input id="date" className="field" type="date" max={localDate()} value={receivedAt} onChange={(e) => setReceivedAt(e.target.value)} required /></div><div className="col-span-full"><label className="field-label" htmlFor="note">Receipt note</label><textarea id="note" className="textarea-field min-h-[72px] py-3" value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000} placeholder="Optional receiving notes" /></div></div></section>
    <section className="card overflow-hidden"><div className="card-heading"><div><h2 className="card-title">Receive units · {purchaseNumber}</h2><div className="card-subtitle">Enter actual unit cost for every line received now.</div></div><div className="flex gap-2"><button type="button" onClick={setAllRemaining} className="button button-secondary !min-h-[34px] !px-3">Receive all remaining</button><button type="button" onClick={clearQuantities} className="button button-quiet !min-h-[34px] !px-2">Clear</button></div></div><div className="divide-y divide-slate-100">{lines.map((line) => { const left = remaining(line); const quantity = quantities[line.purchaseLineId] ?? 0; const exceeds = quantity > left; return <div key={line.purchaseLineId} className="grid grid-cols-1 gap-3 px-4 py-4 sm:grid-cols-[minmax(0,1fr)_100px_100px_150px] sm:items-end sm:px-5"><div><div className="text-[12px] font-semibold text-slate-700">{line.productTitle} · {line.variantLabel}</div><div className="mt-1 text-[10px] text-slate-400">{line.sku} · ordered {line.quantityOrdered}, received {line.quantityReceived}, remaining {left}</div></div><div><label className="field-label">Receive now</label><input className="field !min-h-[38px] !px-2" type="number" min="0" max={overReceive ? 100000 : left} step="1" value={quantity} onChange={(e) => setQuantities((current) => ({ ...current, [line.purchaseLineId]: Math.max(0, Number(e.target.value) || 0) }))} /></div><div><label className="field-label">Actual cost</label><input className="field !min-h-[38px] !px-2" type="number" min="0" step="0.01" value={costs[line.purchaseLineId] ?? ""} onChange={(e) => setCosts((current) => ({ ...current, [line.purchaseLineId]: e.target.value }))} placeholder="Required" /></div><div className="pb-2 text-right text-[11px] font-semibold text-slate-600">{quantity && costs[line.purchaseLineId] ? formatBDT(money(costs[line.purchaseLineId]).mul(quantity).toString()) : "—"}{exceeds ? <div className="mt-1 text-[9px] text-rose-600">Over by {quantity - left}</div> : null}</div></div>; })}</div></section>
    {canOverReceive ? <section className="card p-5"><label className="flex cursor-pointer items-start gap-3 text-[11px] text-slate-600"><input type="checkbox" checked={overReceive} onChange={(e) => setOverReceive(e.target.checked)} className="mt-1" /><span><strong>Allow over-receiving</strong><span className="mt-1 block text-[10px] leading-5 text-slate-400">Administrator-only. Use only when the supplier physically delivered more than the ordered quantity.</span></span></label>{overReceive ? <div className="mt-4"><label className="field-label" htmlFor="overReason">Reason <span className="text-rose-500">(required)</span></label><textarea id="overReason" className="textarea-field min-h-[70px] py-3" value={overReceiveReason} onChange={(e) => setOverReceiveReason(e.target.value)} maxLength={500} minLength={5} placeholder="Explain the approved quantity difference" /></div> : null}</section> : null}
    <div className="card flex flex-wrap items-center justify-between gap-3 p-5"><div><div className="text-[10px] text-slate-400">Receipt preview</div><div className="mt-1 text-[13px] font-semibold text-slate-700">{totalQuantity} units → {stores.find((store) => store.id === storeId)?.name ?? "selected store"}</div><div className="mt-1 text-[9px] text-slate-400">{preview.missing ? "Receipt value incomplete: enter actual cost for each received line." : "Actual receiving value"}</div></div><div className="text-right text-[17px] font-bold text-[#28553a]">{formatBDT(preview.total.toString())}</div></div>
    {message ? <div role="alert" className="banner banner-error">{message}</div> : null}
    <div className="sticky bottom-3 z-10 flex items-center justify-between rounded-xl border border-slate-200 bg-white/95 p-3 shadow-soft backdrop-blur"><Link href={`/purchases/${purchaseId}`} className="button button-quiet"><ArrowLeft size={15} />Cancel</Link><button className="button button-primary min-w-[156px]" type="submit" disabled={busy || totalQuantity <= 0 || !storeId || preview.missing || overReceive && overReceiveReason.trim().length < 5}>{busy ? <LoaderCircle size={15} className="animate-spin" /> : <Check size={15} />}{busy ? "Receiving…" : "Confirm receipt"}</button></div>
  </form>;
}
