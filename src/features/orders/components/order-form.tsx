"use client";

import { useMemo, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AlertCircle, ArrowLeft, Check, LoaderCircle, Plus, Search, Trash2, UserRoundCheck, UserRoundPlus } from "lucide-react";
import { createOrderAction, customerMatchAction } from "@/features/orders/actions";
import { calculateOrderTotals } from "@/features/orders/calculations";
import { formatBDT } from "@/lib/money";
import { normalizeBangladeshPhone } from "@/lib/phone";

type Store = { id: string; name: string; code: string };
type ProductVariant = { id: string; sku: string; label: string; productTitle: string; baseSku: string; imageUrl: string | null; sellingPrice: string; discountPrice: string | null; balances: { storeId: string; storeName: string; available: number }[] };
type CustomerAddress = { id: string; label: string | null; addressLine: string; district: string; area: string | null; additionalInfo: string | null; isDefault: boolean };
type CustomerMatch = { id: string; name: string; phone: string | null; alternatePhone: string | null; addresses: CustomerAddress[]; orderCount: number; lastOrderAt: string | null };
type OrderLineDraft = { variantId: string; quantity: number; unitPrice: string; discountType: "FIXED" | "PERCENT" | null; discountValue: string };

type Props = {
  stores: Store[];
  variants: ProductVariant[];
  defaultStoreId: string;
  canEditPrice: boolean;
};

function localDateTime(): string {
  const now = new Date();
  return new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

export function OrderForm({ stores, variants, defaultStoreId, canEditPrice }: Props) {
  const router = useRouter();
  const [busy, startTransition] = useTransition();
  const [matching, setMatching] = useState(false);
  const [message, setMessage] = useState("");
  const [channel, setChannel] = useState<"FACEBOOK" | "IN_STORE" | "OTHER">("FACEBOOK");
  const [storeId, setStoreId] = useState(defaultStoreId || stores[0]?.id || "");
  const [orderAt, setOrderAt] = useState(localDateTime());
  const [customerName, setCustomerName] = useState("");
  const [phone, setPhone] = useState("");
  const [alternatePhone, setAlternatePhone] = useState("");
  const [customerId, setCustomerId] = useState("");
  const [customerMatch, setCustomerMatch] = useState<CustomerMatch | null>(null);
  const [matches, setMatches] = useState<CustomerMatch[]>([]);
  const [addressId, setAddressId] = useState("");
  const [addressLine, setAddressLine] = useState("");
  const [district, setDistrict] = useState("");
  const [area, setArea] = useState("");
  const [saveAddress, setSaveAddress] = useState(false);
  const [deliveryCharge, setDeliveryCharge] = useState("");
  const [orderDiscountType, setOrderDiscountType] = useState<"FIXED" | "PERCENT" | null>(null);
  const [orderDiscountValue, setOrderDiscountValue] = useState("");
  const [internalNote, setInternalNote] = useState("");
  const [courierNote, setCourierNote] = useState("");
  const [selectedVariant, setSelectedVariant] = useState("");
  const [lines, setLines] = useState<OrderLineDraft[]>([]);

  const calculations = useMemo(() => {
    try {
      if (!lines.length || lines.some((line) => line.discountType && !line.discountValue) || orderDiscountType && !orderDiscountValue) return null;
      return calculateOrderTotals(
        lines.map((line) => ({ quantity: line.quantity, unitPrice: line.unitPrice, discount: line.discountType ? { type: line.discountType, value: line.discountValue } : null })),
        orderDiscountType ? { type: orderDiscountType, value: orderDiscountValue } : null,
        channel === "IN_STORE" ? 0 : deliveryCharge || 0,
      );
    } catch { return null; }
  }, [lines, orderDiscountType, orderDiscountValue, deliveryCharge, channel]);

  const currentVariant = variants.find((variant) => variant.id === selectedVariant);
  const currentAvailable = currentVariant?.balances.find((balance) => balance.storeId === storeId)?.available ?? 0;

  function addVariant() {
    const variant = variants.find((item) => item.id === selectedVariant);
    if (!variant) return;
    if (channel === "IN_STORE" && currentAvailable <= 0) { setMessage("In-store orders can only include variants with available stock at the selected store."); return; }
    setLines((previous) => {
      const existingIndex = previous.findIndex((line) => line.variantId === variant.id);
      if (existingIndex >= 0) return previous.map((line, index) => index === existingIndex ? { ...line, quantity: line.quantity + 1 } : line);
      return [...previous, { variantId: variant.id, quantity: 1, unitPrice: variant.discountPrice ?? variant.sellingPrice, discountType: null, discountValue: "" }];
    });
    setSelectedVariant(""); setMessage("");
  }

  function updateLine(variantId: string, patch: Partial<OrderLineDraft>) {
    setLines((previous) => previous.map((line) => line.variantId === variantId ? { ...line, ...patch } : line));
  }

  function removeLine(variantId: string) { setLines((previous) => previous.filter((line) => line.variantId !== variantId)); }

  async function checkCustomerMatches() {
    if (channel === "IN_STORE" || !normalizeBangladeshPhone(phone)) { setMatches([]); return; }
    setMatching(true);
    const result = await customerMatchAction(phone, storeId);
    setMatching(false);
    setMatches(result.ok ? result.matches : []);
  }

  function selectCustomer(customer: CustomerMatch) {
    setCustomerMatch(customer); setCustomerId(customer.id); setCustomerName(customer.name); setPhone(customer.phone ?? ""); setAlternatePhone(customer.alternatePhone ?? "");
    const address = customer.addresses.find((item) => item.isDefault) ?? customer.addresses[0];
    if (address) { setAddressId(address.id); setAddressLine(address.addressLine); setDistrict(address.district); setArea(address.area ?? ""); }
    else { setAddressId(""); setAddressLine(""); setDistrict(""); setArea(""); }
    setMatches([]);
  }

  function clearCustomer() {
    setCustomerMatch(null); setCustomerId(""); setAddressId(""); setCustomerName(""); setPhone(""); setAlternatePhone(""); setAddressLine(""); setDistrict(""); setArea("");
  }

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault(); setMessage("");
    if (!lines.length) { setMessage("Add at least one product to the order."); return; }
    if (channel === "IN_STORE" && calculations && calculations.customerCollectable.toFixed(2) === "0.00") { setMessage("In-store order total must be greater than zero."); return; }
    const idempotencyKey = crypto.randomUUID();
    startTransition(async () => {
      const result = await createOrderAction({
        channel, orderAt: new Date(orderAt).toISOString(), storeId, internalNote, courierNote,
        customerId, customerName, phone, alternatePhone, addressId, addressLine, district, area, saveAddress,
        deliveryCharge: channel === "IN_STORE" ? "" : deliveryCharge,
        orderDiscountType, orderDiscountValue,
        idempotencyKey,
        lines,
      });
      setMessage(result.message);
      if (result.ok && result.id) { router.push(`/orders/${result.id}`); router.refresh(); }
    });
  }

  return <form onSubmit={submit} className="space-y-4">
    {channel === "IN_STORE" ? <div className="banner"><Check size={16} className="mt-0.5 shrink-0" /><div><strong>In-store sale:</strong> this order becomes Delivered immediately, is fully paid, deducts stock now and does not use a courier. There is no delivery charge or outstanding balance.</div></div> : null}
    <div className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,1.5fr)_minmax(290px,.72fr)]">
      <div className="space-y-4">
        <section className="card form-section">
          <h2 className="form-section-title">Order information</h2><p className="form-section-desc">Choose the channel, business date and operating store.</p>
          <div className="form-grid">
            <div><label className="field-label" htmlFor="channel">Channel</label><select id="channel" className="select-field" value={channel} onChange={(e) => { const value = e.target.value as typeof channel; setChannel(value); if (value === "IN_STORE") { setDeliveryCharge(""); setMatches([]); } }}><option value="FACEBOOK">Facebook</option><option value="IN_STORE">In-store</option><option value="OTHER">Other</option></select></div>
            <div><label className="field-label" htmlFor="storeId">Store</label><select id="storeId" className="select-field" value={storeId} onChange={(e) => setStoreId(e.target.value)} required>{stores.map((store) => <option key={store.id} value={store.id}>{store.name}</option>)}</select></div>
            <div><label className="field-label" htmlFor="orderAt">Order date</label><input id="orderAt" className="field" type="datetime-local" max={localDateTime()} value={orderAt} onChange={(e) => setOrderAt(e.target.value)} required /></div>
            <div><label className="field-label" htmlFor="internalNote">Internal note</label><input id="internalNote" className="field" value={internalNote} onChange={(e) => setInternalNote(e.target.value)} placeholder="Visible to your team only" maxLength={5000} /></div>
            {channel !== "IN_STORE" ? <div className="col-span-full"><label className="field-label" htmlFor="courierNote">Courier note</label><input id="courierNote" className="field" value={courierNote} onChange={(e) => setCourierNote(e.target.value)} placeholder="Optional instructions for delivery" maxLength={2000} /></div> : null}
          </div>
        </section>

        <section className="card form-section">
          <div className="flex items-start justify-between gap-3"><div><h2 className="form-section-title">Customer</h2><p className="form-section-desc">Phone numbers are matched, never merged automatically.</p></div>{customerMatch ? <button type="button" className="text-link" onClick={clearCustomer}>Enter new data</button> : null}</div>
          {customerMatch ? <div className="banner mb-4"><UserRoundCheck size={16} className="mt-0.5 shrink-0" /><div>Using <strong>{customerMatch.name}</strong> · {customerMatch.phone ?? "No primary phone"} · {customerMatch.orderCount} orders. Name and phone are read-only for this order.</div></div> : null}
          <div className="form-grid">
            <div><label className="field-label" htmlFor="customerName">Customer name {channel !== "IN_STORE" ? <span className="text-rose-500">*</span> : <span className="text-slate-400">(optional)</span>}</label><input id="customerName" className="field" value={customerName} onChange={(e) => setCustomerName(e.target.value)} readOnly={Boolean(customerMatch)} required={channel !== "IN_STORE" && !customerId} maxLength={150} placeholder={channel === "IN_STORE" ? "Walk-in customer" : "Full name"} /></div>
            <div><label className="field-label" htmlFor="phone">Phone {channel !== "IN_STORE" ? <span className="text-rose-500">*</span> : <span className="text-slate-400">(optional)</span>}</label><div className="flex gap-2"><input id="phone" className="field" value={phone} onChange={(e) => { setPhone(e.target.value); if (customerMatch) clearCustomer(); }} onBlur={checkCustomerMatches} readOnly={Boolean(customerMatch)} required={channel !== "IN_STORE" && !customerId} maxLength={32} placeholder="01XXXXXXXXX or +880…" /><button type="button" onClick={checkCustomerMatches} disabled={matching || !normalizeBangladeshPhone(phone)} className="button button-secondary !min-h-[42px] !px-3" aria-label="Find matching customers">{matching ? <LoaderCircle size={15} className="animate-spin" /> : <Search size={15} />}</button></div></div>
            {!customerMatch ? <div><label className="field-label" htmlFor="alternatePhone">Alternative phone</label><input id="alternatePhone" className="field" value={alternatePhone} onChange={(e) => setAlternatePhone(e.target.value)} maxLength={32} placeholder="Optional" /></div> : null}
            {channel !== "IN_STORE" ? <>
              {customerMatch?.addresses.length ? <div><label className="field-label" htmlFor="savedAddress">Saved address</label><select id="savedAddress" className="select-field" value={addressId} onChange={(e) => { const address = customerMatch.addresses.find((item) => item.id === e.target.value); setAddressId(e.target.value); if (address) { setAddressLine(address.addressLine); setDistrict(address.district); setArea(address.area ?? ""); } }}><option value="">Enter a new address</option>{customerMatch.addresses.map((address) => <option key={address.id} value={address.id}>{address.label ?? address.district} — {address.addressLine}</option>)}</select></div> : null}
              <div className="col-span-full"><label className="field-label" htmlFor="addressLine">Delivery address <span className="text-rose-500">*</span></label><textarea id="addressLine" className="textarea-field min-h-[76px] py-3" value={addressLine} onChange={(e) => { setAddressLine(e.target.value); setAddressId(""); }} required={!addressId} maxLength={2000} placeholder="House, road, area and delivery details" /></div>
              <div><label className="field-label" htmlFor="district">District <span className="text-rose-500">*</span></label><input id="district" className="field" value={district} onChange={(e) => { setDistrict(e.target.value); setAddressId(""); }} required={!addressId} maxLength={100} placeholder="e.g. Bogura" /></div>
              <div><label className="field-label" htmlFor="area">Area / upazila</label><input id="area" className="field" value={area} onChange={(e) => { setArea(e.target.value); setAddressId(""); }} maxLength={100} placeholder="Optional" /></div>
              {customerMatch ? <label className="col-span-full flex items-center gap-2 text-[11px] text-slate-500"><input type="checkbox" checked={saveAddress} onChange={(e) => setSaveAddress(e.target.checked)} />Save this new address to the customer profile</label> : null}
            </> : <div className="col-span-full"><label className="field-label" htmlFor="walkinAddress">Address <span className="text-slate-400">(optional for walk-ins)</span></label><input id="walkinAddress" className="field" value={addressLine} onChange={(e) => setAddressLine(e.target.value)} placeholder="Optional customer address" /></div>}
          </div>
          {matches.length ? <div className="mt-4 rounded-xl border border-emerald-100 bg-[#f7fbf8] p-3"><div className="mb-2 flex items-center gap-2 text-[11px] font-semibold text-[#356d4f]"><UserRoundPlus size={15} />Existing customer matches · choose one or continue as new</div><div className="space-y-2">{matches.map((match) => <div key={match.id} className="flex flex-col justify-between gap-2 rounded-lg border border-slate-100 bg-white p-3 sm:flex-row sm:items-center"><div><div className="text-[12px] font-semibold text-slate-700">{match.name}</div><div className="mt-1 text-[10px] text-slate-400">{match.phone ?? "—"}{match.alternatePhone ? ` · Alt: ${match.alternatePhone}` : ""} · {match.orderCount} orders · {match.addresses[0]?.district ?? "No saved address"}</div></div><button type="button" className="button button-secondary !min-h-[34px] !px-3" onClick={() => selectCustomer(match)}>Use this customer</button></div>)}</div><button type="button" className="mt-2 text-[10px] font-semibold text-slate-500 underline" onClick={() => setMatches([])}>Enter new data instead</button></div> : null}
        </section>

        <section className="card form-section">
          <div className="flex flex-wrap items-start justify-between gap-3"><div><h2 className="form-section-title">Order items</h2><p className="form-section-desc">Select a variant, then adjust quantity and line discount. Duplicate variants are combined.</p></div><span className="rounded-full bg-slate-100 px-2.5 py-1 text-[10px] text-slate-500">{lines.length} lines</span></div>
          <div className="flex flex-col gap-2 sm:flex-row"><select className="select-field flex-1" value={selectedVariant} onChange={(e) => setSelectedVariant(e.target.value)} aria-label="Choose product variant"><option value="">Search / select product variant</option>{variants.map((variant) => { const available = variant.balances.find((balance) => balance.storeId === storeId)?.available ?? 0; return <option key={variant.id} value={variant.id} disabled={channel === "IN_STORE" && available <= 0}>{variant.productTitle} · {variant.label} · {variant.sku} · {channel === "IN_STORE" ? `${available} available` : "online"}</option>; })}</select><button type="button" className="button button-secondary" onClick={addVariant} disabled={!selectedVariant}><Plus size={15} />Add item</button></div>
          {currentVariant ? <div className="mt-2 text-[10px] text-slate-400">{currentVariant.productTitle} · {currentVariant.sku} · {currentAvailable} available at this store{currentVariant.balances.filter((balance) => balance.storeId !== storeId && balance.available > 0).map((balance) => ` · ${balance.available} at ${balance.storeName}`).join("")}</div> : null}
          {lines.length ? <div className="mt-4 space-y-3">{lines.map((line) => {
            const variant = variants.find((item) => item.id === line.variantId);
            const available = variant?.balances.find((balance) => balance.storeId === storeId)?.available ?? 0;
            const lineNet = (() => { try { return calculateOrderTotals([{ quantity: line.quantity, unitPrice: line.unitPrice, discount: line.discountType && line.discountValue ? { type: line.discountType, value: line.discountValue } : null }]).lines[0]?.net.toString() ?? "0"; } catch { return "0"; } })();
            return <div key={line.variantId} className="rounded-xl border border-slate-100 bg-white p-3 sm:p-4">
              <div className="flex items-start justify-between gap-3"><div className="min-w-0"><div className="truncate text-[12px] font-semibold text-slate-700">{variant?.productTitle ?? "Product"} · {variant?.label}</div><div className="mt-1 text-[10px] text-slate-400">{variant?.sku} · {available} available {line.quantity > available ? <span className="ml-1 rounded bg-amber-50 px-1.5 py-0.5 text-amber-700">Pre-order shortfall {line.quantity - available}</span> : null}</div></div><button type="button" onClick={() => removeLine(line.variantId)} className="grid h-8 w-8 shrink-0 place-items-center rounded-lg text-slate-400 hover:bg-rose-50 hover:text-rose-600" aria-label="Remove order line"><Trash2 size={15} /></button></div>
              <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
                <div><label className="field-label">Quantity</label><input className="field !min-h-[38px]" type="number" min="1" max={channel === "IN_STORE" ? Math.max(1, available) : 100000} step="1" value={line.quantity} onChange={(e) => updateLine(line.variantId, { quantity: Math.max(1, Number(e.target.value) || 1) })} /></div>
                <div><label className="field-label">Unit price</label><input className="field !min-h-[38px]" type="number" min="0" step="0.01" value={line.unitPrice} readOnly={!canEditPrice} onChange={(e) => updateLine(line.variantId, { unitPrice: e.target.value })} /><div className="field-hint">{canEditPrice ? "Price override enabled" : "Permission controlled"}</div></div>
                <div><label className="field-label">Line discount</label><div className="flex gap-1"><select className="select-field !min-h-[38px] !w-[74px] !px-1" value={line.discountType ?? ""} onChange={(e) => updateLine(line.variantId, { discountType: e.target.value ? e.target.value as "FIXED" | "PERCENT" : null, discountValue: e.target.value ? line.discountValue : "" })}><option value="">None</option><option value="FIXED">৳</option><option value="PERCENT">%</option></select><input className="field !min-h-[38px] !px-2" type="number" min="0" step="0.01" disabled={!line.discountType} value={line.discountValue} onChange={(e) => updateLine(line.variantId, { discountValue: e.target.value })} /></div></div>
                <div><label className="field-label">Line total</label><div className="flex min-h-[38px] items-center text-[13px] font-semibold text-[#28553a]">{formatBDT(lineNet)}</div></div>
              </div>
            </div>;
          })}</div> : <div className="mt-3 rounded-lg border border-dashed border-slate-200 py-8 text-center text-[11px] text-slate-400">No products selected yet.</div>}
        </section>
      </div>

      <aside className="space-y-4 xl:sticky xl:top-[90px] xl:self-start">
        <section className="card form-section">
          <div className="flex items-center justify-between"><div><h2 className="form-section-title">Financial summary</h2><p className="form-section-desc">Exact BDT amounts. Discounts are applied before delivery.</p></div><span className="rounded-lg bg-[#eef5f0] px-2 py-1 text-[9px] font-bold text-[#3a7652]">BDT</span></div>
          <div className="space-y-3 text-[11px]">
            <div className="flex justify-between text-slate-500"><span>Gross product amount</span><span>{calculations ? formatBDT(calculations.grossProductAmount.toString()) : "৳0.00"}</span></div>
            <div className="flex justify-between text-slate-500"><span>Line discounts</span><span>−{calculations ? formatBDT(calculations.lineDiscountTotal.toString()) : "৳0.00"}</span></div>
            <div className="flex items-center justify-between gap-2 border-t border-slate-100 pt-3"><span className="text-slate-500">Order discount</span><div className="flex gap-1"><select className="select-field !min-h-[32px] !w-[82px] !px-2" value={orderDiscountType ?? ""} onChange={(e) => setOrderDiscountType(e.target.value ? e.target.value as "FIXED" | "PERCENT" : null)}><option value="">None</option><option value="FIXED">Fixed</option><option value="PERCENT">%</option></select><input className="field !min-h-[32px] !w-[88px] !px-2" type="number" min="0" step="0.01" disabled={!orderDiscountType} value={orderDiscountValue} onChange={(e) => setOrderDiscountValue(e.target.value)} /></div></div>
            <div className="flex justify-between text-slate-500"><span>Order discount amount</span><span>−{calculations ? formatBDT(calculations.orderDiscountAmount.toString()) : "৳0.00"}</span></div>
            <div className="flex justify-between font-semibold text-slate-700"><span>Net product amount</span><span>{calculations ? formatBDT(calculations.netProductAmount.toString()) : "৳0.00"}</span></div>
            {channel !== "IN_STORE" ? <div className="flex items-center justify-between gap-2 text-slate-500"><label htmlFor="deliveryCharge">Delivery charge</label><input id="deliveryCharge" className="field !min-h-[36px] !w-[116px] !text-right" type="number" min="0" step="0.01" value={deliveryCharge} onChange={(e) => setDeliveryCharge(e.target.value)} /></div> : <div className="flex justify-between text-slate-400"><span>Delivery charge</span><span>—</span></div>}
            <div className="mt-1 flex items-center justify-between border-t border-slate-200 pt-4"><span className="text-[12px] font-bold text-slate-700">Customer collectable</span><span className="text-[19px] font-bold tracking-tight text-[#174b3a]">{calculations ? formatBDT(calculations.customerCollectable.toString()) : "৳0.00"}</span></div>
            {channel === "IN_STORE" ? <div className="rounded-lg bg-[#f0f7f2] p-3"><div className="text-[10px] font-semibold text-[#3c6c4c]">Amount paid</div><div className="mt-1 text-[15px] font-bold text-[#174b3a]">{calculations ? formatBDT(calculations.customerCollectable.toString()) : "৳0.00"}</div><div className="mt-1 text-[9px] text-[#70917a]">Read-only · must equal the final total</div></div> : <div className="rounded-lg bg-slate-50 p-3 text-[10px] leading-5 text-slate-500">Online orders do not reserve stock until confirmed. If any line exceeds available stock, the order is saved as a Pre-order.</div>}
          </div>
        </section>
        {message ? <div role="alert" className="banner banner-error"><AlertCircle size={15} className="mt-0.5 shrink-0" />{message}</div> : null}
        <div className="sticky bottom-3 z-10 flex items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white/95 p-3 shadow-soft backdrop-blur"><Link href="/orders" className="button button-quiet !px-2"><ArrowLeft size={15} />Cancel</Link><button type="submit" className="button button-primary min-w-[136px]" disabled={busy || !lines.length || !storeId}>{busy ? <LoaderCircle size={15} className="animate-spin" /> : <Check size={15} />}{busy ? "Saving…" : "Create order"}</button></div>
      </aside>
    </div>
  </form>;
}
