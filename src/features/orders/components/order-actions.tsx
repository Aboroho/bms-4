"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Check, LoaderCircle, Truck } from "lucide-react";
import { confirmOrderAction, markOrderDispatchedAction } from "@/features/orders/actions";

export function OrderActions({ orderId, status, canConfirm, canDispatch }: { orderId: string; status: string; canConfirm: boolean; canDispatch: boolean }) {
  const router = useRouter();
  const [busy, startTransition] = useTransition();
  const [message, setMessage] = useState("");
  function confirm() {
    if (!window.confirm("Confirm this order and reserve all listed quantities at its store? Availability will be checked again before saving.")) return;
    startTransition(async () => { const result = await confirmOrderAction(orderId); setMessage(result.message); if (result.ok) router.refresh(); });
  }
  function dispatch() {
    if (!window.confirm("Confirm the courier has physically received this parcel? On-hand stock will be deducted, reservations released, and current cost copied into each order line.")) return;
    startTransition(async () => { const result = await markOrderDispatchedAction(orderId, crypto.randomUUID()); setMessage(result.message); if (result.ok) router.refresh(); });
  }
  return <div className="space-y-3">
    {canConfirm && status === "PENDING" ? <button type="button" className="button button-primary w-full" onClick={confirm} disabled={busy}>{busy ? <LoaderCircle size={15} className="animate-spin" /> : <Check size={15} />}Confirm &amp; reserve stock</button> : null}
    {canDispatch && status === "READY_TO_DISPATCH" ? <button type="button" className="button button-primary w-full" onClick={dispatch} disabled={busy}>{busy ? <LoaderCircle size={15} className="animate-spin" /> : <Truck size={15} />}Mark dispatched</button> : null}
    {message ? <div role="status" className={`banner ${message.toLowerCase().includes("could not") || message.toLowerCase().includes("insufficient") ? "banner-error" : ""}`}>{message}</div> : null}
    {status === "CONFIRMED" ? <div className="rounded-lg border border-amber-100 bg-amber-50 p-3 text-[10px] leading-5 text-amber-800">Courier submission is unavailable until Steadfast credentials are configured. The order remains Confirmed; no courier success is simulated.</div> : null}
  </div>;
}
