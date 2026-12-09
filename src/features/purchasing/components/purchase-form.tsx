"use client";

import { useMemo, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft, Check, LoaderCircle, Plus, Trash2 } from "lucide-react";
import Decimal from "decimal.js";
import { createPurchaseAction } from "@/features/purchasing/actions";
import { formatBDT, money } from "@/lib/money";

type Supplier = { id: string; name: string };
type Store = { id: string; name: string };
type Variant = { id: string; sku: string; label: string; title: string; baseSku: string };
type Line = { variantId: string; quantity: number; plannedUnitCost: string };

function localDate(): string { return new Date(Date.now() - new Date().getTimezoneOffset() * 60_000).toISOString().slice(0, 10); }

export function PurchaseForm({ suppliers, stores, variants, defaultStoreId, canViewCosts }: { suppliers: Supplier[]; stores: Store[]; variants: Variant[]; defaultStoreId: string; canViewCosts: boolean }) {
  const router = useRouter();
  const [busy, startTransition] = useTransition();
  const [supplierId, setSupplierId] = useState("");
  const [storeId, setStoreId] = useState(defaultStoreId || stores[0]?.id || "");
  const [purchasedAt, setPurchasedAt] = useState(localDate());
  const [invoiceNumber, setInvoiceNumber] = useState("");
  const [note, setNote] = useState("");
  const [basePlannedCost, setBasePlannedCost] = useState("");
  const [selectedVariant, setSelectedVariant] = useState("");
  const [lines, setLines] = useState<Line[]>([]);
  const [message, setMessage] = useState("");

  const totalUnits = lines.reduce((sum, line) => sum + line.quantity, 0);
  const planned = useMemo(() => {
    let total = new Decimal(0); let incomplete = 0;
    for (const line of lines) {
      if (!line.plannedUnitCost) incomplete += line.quantity;
      else total = total.plus(money(line.plannedUnitCost).mul(line.quantity));
    }
    return { total: money(total), incomplete };
  }, [lines]);

  function addLine() {
    const variant = variants.find((item) => item.id === selectedVariant);
    if (!variant) return;
    if (lines.some((line) => line.variantId === variant.id)) { setMessage("This variant is already included. Update its quantity instead."); return; }
    setLines((current) => [...current, { variantId: variant.id, quantity: 1, plannedUnitCost: basePlannedCost }]);
    setSelectedVariant(""); setMessage("");
  }

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault(); setMessage("");
    const idempotencyKey = crypto.randomUUID();
    startTransition(async () => {
      const result = await createPurchaseAction({
        supplierId, storeId, purchasedAt: new Date(`${purchasedAt}T00:00:00+06:00`).toISOString(), invoiceNumber, note,
        idempotencyKey, lines,
      });
      setMessage(result.message);
      if (result.ok && result.id) { router.push(`/purchases/${result.id}`); router.refresh(); }
    });
  }

  return <form onSubmit={submit} className="space-y-4">
    <div className="card form-section">
      <h2 className="form-section-title">Purchase information</h2><p className="form-section-desc">Creating a purchase order does not change stock or catalogue current cost.</p>
      <div className="form-grid">
        <div><label className="field-label" htmlFor="supplier">Supplier <span className="text-rose-500">*</span></label><select id="supplier" className="select-field" value={supplierId} onChange={(e) => setSupplierId(e.target.value)} required><option value="">Choose supplier</option>{suppliers.map((supplier) => <option key={supplier.id} value={supplier.id}>{supplier.name}</option>)}</select>{!suppliers.length ? <div className="field-hint">Create a supplier first.</div> : null}</div>
        <div><label className="field-label" htmlFor="store">Default receiving store <span className="text-rose-500">*</span></label><select id="store" className="select-field" value={storeId} onChange={(e) => setStoreId(e.target.value)} required>{stores.map((store) => <option key={store.id} value={store.id}>{store.name}</option>)}</select></div>
        <div><label className="field-label" htmlFor="purchasedAt">Purchase date <span className="text-rose-500">*</span></label><input id="purchasedAt" type="date" className="field" max={localDate()} value={purchasedAt} onChange={(e) => setPurchasedAt(e.target.value)} required /></div>
        <div><label className="field-label" htmlFor="invoice">Supplier invoice number</label><input id="invoice" className="field" value={invoiceNumber} onChange={(e) => setInvoiceNumber(e.target.value)} maxLength={100} placeholder="Optional" /></div>
        <div className="col-span-full"><label className="field-label" htmlFor="note">Note</label><textarea id="note" className="textarea-field min-h-[82px] py-3" value={note} onChange={(e) => setNote(e.target.value)} maxLength={3000} placeholder="Optional purchase note" /></div>
      </div>
    </div>
    <div className="card form-section">
      <div className="flex flex-wrap items-start justify-between gap-3"><div><h2 className="form-section-title">Products &amp; quantities</h2><p className="form-section-desc">Select active variants. Planned costs belong only to this purchase and never update catalogue costs.</p></div><span className="rounded-full bg-slate-100 px-2.5 py-1 text-[10px] text-slate-500">{totalUnits} units</span></div>
      <div className="form-grid">
        {canViewCosts ? <div><label className="field-label" htmlFor="baseCost">Default planned unit cost (BDT)</label><input id="baseCost" className="field" type="number" min="0" step="0.01" value={basePlannedCost} onChange={(e) => setBasePlannedCost(e.target.value)} placeholder="Optional" /><div className="field-hint">Applied to newly added variants; edit any line below.</div></div> : <div className="banner col-span-full">Purchase costs are hidden because your role does not include costs.view.</div>}
        <div className="flex items-end gap-2"><div className="flex-1"><label className="field-label" htmlFor="variant">Add variant</label><select id="variant" className="select-field" value={selectedVariant} onChange={(e) => setSelectedVariant(e.target.value)}><option value="">Choose product / variant</option>{variants.map((variant) => <option key={variant.id} value={variant.id}>{variant.title} · {variant.label} · {variant.sku}</option>)}</select></div><button type="button" className="button button-secondary" onClick={addLine} disabled={!selectedVariant}><Plus size={15} />Add</button></div>
      </div>
      {lines.length ? <div className="mt-5 space-y-2">{lines.map((line) => { const variant = variants.find((item) => item.id === line.variantId); return <div key={line.variantId} className="grid grid-cols-[minmax(0,1fr)_90px_130px_36px] items-end gap-2 rounded-xl border border-slate-100 bg-white p-3 sm:grid-cols-[minmax(0,1fr)_110px_160px_38px]"><div className="min-w-0 pb-1"><div className="truncate text-[11px] font-semibold text-slate-700">{variant?.title} · {variant?.label}</div><div className="mt-1 text-[9px] text-slate-400">{variant?.sku}</div></div><div><label className="field-label">Qty</label><input className="field !min-h-[37px] !px-2" type="number" min="1" step="1" value={line.quantity} onChange={(e) => setLines((current) => current.map((item) => item.variantId === line.variantId ? { ...item, quantity: Math.max(1, Number(e.target.value) || 1) } : item))} /></div><div><label className="field-label">{canViewCosts ? "Planned unit cost" : "Planned cost"}</label><input className="field !min-h-[37px] !px-2" type="number" min="0" step="0.01" disabled={!canViewCosts} value={line.plannedUnitCost} onChange={(e) => setLines((current) => current.map((item) => item.variantId === line.variantId ? { ...item, plannedUnitCost: e.target.value } : item))} placeholder="Not set" /></div><button type="button" className="grid h-9 w-9 place-items-center rounded-lg text-slate-400 hover:bg-rose-50 hover:text-rose-600" aria-label="Remove variant" onClick={() => setLines((current) => current.filter((item) => item.variantId !== line.variantId))}><Trash2 size={14} /></button></div>; })}</div> : <div className="mt-4 rounded-lg border border-dashed border-slate-200 py-8 text-center text-[11px] text-slate-400">No purchase lines added yet.</div>}
      {canViewCosts ? <div className="mt-5 flex flex-wrap items-center justify-between gap-2 rounded-xl bg-[#f5f8f5] p-4"><div><div className="text-[10px] text-slate-500">Estimated planned purchase value</div><div className="mt-1 text-[17px] font-bold text-[#28553a]">{formatBDT(planned.total.toString())}</div></div>{planned.incomplete ? <div className="text-right text-[10px] text-amber-700">Excludes {planned.incomplete} unit(s)<br />with no planned cost</div> : <div className="text-[10px] text-slate-400">All lines have planned cost</div>}</div> : null}
    </div>
    {message ? <div role="alert" className="banner banner-error">{message}</div> : null}
    <div className="sticky bottom-3 z-10 flex items-center justify-between rounded-xl border border-slate-200 bg-white/95 p-3 shadow-soft backdrop-blur"><Link href="/purchases" className="button button-quiet"><ArrowLeft size={15} />Cancel</Link><button type="submit" className="button button-primary min-w-[158px]" disabled={busy || !supplierId || !storeId || !lines.length}>{busy ? <LoaderCircle size={15} className="animate-spin" /> : <Check size={15} />}{busy ? "Saving…" : "Save purchase"}</button></div>
  </form>;
}
