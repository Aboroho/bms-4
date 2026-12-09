"use client";

import { useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { AlertTriangle, ArrowLeft, Check, LoaderCircle } from "lucide-react";
import Link from "next/link";
import { adjustInventoryAction } from "@/features/inventory/actions";

type Store = { id: string; name: string; code: string };
type Variant = { id: string; sku: string; label: string; productTitle: string; balances: { storeId: string; onHand: number; reserved: number; damaged: number }[] };

export function AdjustmentForm({ stores, variants, canOverride, initialStoreId }: { stores: Store[]; variants: Variant[]; canOverride: boolean; initialStoreId: string }) {
  const router = useRouter();
  const [busy, startTransition] = useTransition();
  const [message, setMessage] = useState("");
  const [storeId, setStoreId] = useState(initialStoreId || stores[0]?.id || "");
  const [variantId, setVariantId] = useState("");
  const [bucket, setBucket] = useState<"SELLABLE" | "DAMAGED_WRITE_OFF">("SELLABLE");
  const [direction, setDirection] = useState<"INCREASE" | "DECREASE">("INCREASE");
  const [quantity, setQuantity] = useState(1);
  const [reason, setReason] = useState("STOCK_COUNT_CORRECTION");
  const [note, setNote] = useState("");
  const [overrideNegative, setOverrideNegative] = useState(false);
  const selected = variants.find((variant) => variant.id === variantId);
  const balance = selected?.balances.find((item) => item.storeId === storeId);
  const available = (balance?.onHand ?? 0) - (balance?.reserved ?? 0);
  const projected = useMemo(() => bucket === "SELLABLE" ? (balance?.onHand ?? 0) + (direction === "INCREASE" ? quantity : -quantity) : (balance?.damaged ?? 0) - quantity, [balance, bucket, direction, quantity]);

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault(); setMessage("");
    const idempotencyKey = crypto.randomUUID();
    startTransition(async () => {
      const result = await adjustInventoryAction({ storeId, variantId, bucket, direction, quantity, reason, note, overrideNegative, idempotencyKey });
      setMessage(result.message);
      if (result.ok) { router.push("/inventory"); router.refresh(); }
    });
  }

  return <form onSubmit={submit} className="space-y-4">
    <div className="card form-section">
      <h2 className="form-section-title">Adjustment details</h2><p className="form-section-desc">Each correction is permanent and auditable. Correct mistakes with another adjustment.</p>
      <div className="form-grid">
        <div><label className="field-label" htmlFor="store">Store <span className="text-rose-500">*</span></label><select id="store" className="select-field" value={storeId} onChange={(e) => setStoreId(e.target.value)} required>{stores.map((store) => <option key={store.id} value={store.id}>{store.name}</option>)}</select></div>
        <div><label className="field-label" htmlFor="variant">Product variant <span className="text-rose-500">*</span></label><select id="variant" className="select-field" value={variantId} onChange={(e) => setVariantId(e.target.value)} required><option value="">Select product / SKU</option>{variants.map((variant) => <option key={variant.id} value={variant.id}>{variant.productTitle} · {variant.label} · {variant.sku}</option>)}</select></div>
        <div><label className="field-label" htmlFor="bucket">Stock bucket</label><select id="bucket" className="select-field" value={bucket} onChange={(e) => { const value = e.target.value as typeof bucket; setBucket(value); if (value === "DAMAGED_WRITE_OFF") { setDirection("DECREASE"); setReason("WRITE_OFF_DAMAGED"); } else if (reason === "WRITE_OFF_DAMAGED") setReason("STOCK_COUNT_CORRECTION"); }}><option value="SELLABLE">Sellable on-hand</option><option value="DAMAGED_WRITE_OFF">Damaged write-off</option></select></div>
        {bucket === "SELLABLE" ? <div><label className="field-label" htmlFor="direction">Adjustment</label><select id="direction" className="select-field" value={direction} onChange={(e) => setDirection(e.target.value as typeof direction)}><option value="INCREASE">Increase on-hand</option><option value="DECREASE">Decrease on-hand</option></select></div> : <div className="banner banner-warning self-end"><AlertTriangle size={15} />Damaged stock can only be decreased by a write-off.</div>}
        <div><label className="field-label" htmlFor="quantity">Quantity <span className="text-rose-500">*</span></label><input id="quantity" className="field" type="number" min="1" step="1" max="100000" value={quantity} onChange={(e) => setQuantity(Math.max(1, Number(e.target.value) || 1))} required /></div>
        <div><label className="field-label" htmlFor="reason">Reason <span className="text-rose-500">*</span></label><select id="reason" className="select-field" value={reason} onChange={(e) => setReason(e.target.value)} required><option value="STOCK_COUNT_CORRECTION">Stock count correction</option><option value="LOST">Lost</option><option value="FOUND">Found</option><option value="SAMPLE_OR_GIFT">Sample or gift</option>{bucket === "DAMAGED_WRITE_OFF" ? <option value="WRITE_OFF_DAMAGED">Write-off damaged</option> : null}<option value="OTHER">Other</option></select></div>
        <div className="col-span-full"><label className="field-label" htmlFor="note">Note {reason === "OTHER" ? <span className="text-rose-500">(required, min 5 characters)</span> : <span className="text-slate-400">(optional)</span>}</label><textarea id="note" className="textarea-field min-h-[90px] py-3" value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000} required={reason === "OTHER"} placeholder="Add context for the audit trail…" /></div>
      </div>
    </div>
    {selected ? <div className="card p-5">
      <h3 className="text-[13px] font-semibold text-slate-700">Stock impact preview</h3>
      <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4"><div className="rounded-lg bg-slate-50 p-3"><div className="text-[10px] text-slate-400">Current on-hand</div><div className="mt-1 text-[15px] font-bold">{balance?.onHand ?? 0}</div></div><div className="rounded-lg bg-slate-50 p-3"><div className="text-[10px] text-slate-400">Reserved</div><div className="mt-1 text-[15px] font-bold">{balance?.reserved ?? 0}</div></div><div className="rounded-lg bg-slate-50 p-3"><div className="text-[10px] text-slate-400">Available</div><div className="mt-1 text-[15px] font-bold">{available}</div></div><div className="rounded-lg bg-[#eff6f0] p-3"><div className="text-[10px] text-slate-500">Projected {bucket === "SELLABLE" ? "on-hand" : "damaged"}</div><div className="mt-1 text-[15px] font-bold text-[#28553a]">{projected}</div></div></div>
      {bucket === "SELLABLE" && direction === "DECREASE" && available - quantity < 0 ? canOverride ? <label className="mt-4 flex cursor-pointer items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-[11px] leading-5 text-amber-800"><input type="checkbox" className="mt-1" checked={overrideNegative} onChange={(e) => setOverrideNegative(e.target.checked)} /><span><strong>Administrator override:</strong> allow negative available stock. A reason is recorded in activity history.</span></label> : <div className="banner banner-error mt-4"><AlertTriangle size={15} />This decrease exceeds available units. Ask an administrator to authorize the override.</div> : null}
    </div> : null}
    {message ? <div role="alert" className="banner banner-error">{message}</div> : null}
    <div className="sticky bottom-3 z-10 flex items-center justify-between rounded-xl border border-slate-200 bg-white/95 p-3 shadow-soft backdrop-blur"><Link href="/inventory" className="button button-quiet"><ArrowLeft size={15} />Cancel</Link><button className="button button-primary min-w-[156px]" type="submit" disabled={busy || !variantId || stores.length === 0}>{busy ? <LoaderCircle size={15} className="animate-spin" /> : <Check size={15} />}{busy ? "Recording…" : "Record adjustment"}</button></div>
  </form>;
}
