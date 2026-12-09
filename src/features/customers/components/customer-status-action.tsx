"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Archive, LoaderCircle, RotateCcw } from "lucide-react";
import { setCustomerStatusAction } from "@/features/customers/actions";

export function CustomerStatusAction({ customerId, version, archived, allowed }: { customerId: string; version: number; archived: boolean; allowed: boolean }) {
  const router = useRouter();
  const [busy, startTransition] = useTransition();
  const [message, setMessage] = useState("");
  if (!allowed) return null;

  function update() {
    const nextStatus = archived ? "ACTIVE" : "ARCHIVED";
    if (!window.confirm(archived ? "Restore this customer for future orders?" : "Archive this customer? Existing orders remain unchanged.")) return;
    setMessage("");
    startTransition(async () => {
      const result = await setCustomerStatusAction({ customerId, version, status: nextStatus });
      setMessage(result.message);
      if (result.ok) router.refresh();
    });
  }

  return <div className="flex flex-col items-end gap-1">{message ? <span role="status" className="max-w-64 text-right text-[10px] text-rose-700">{message}</span> : null}<button type="button" onClick={update} disabled={busy} className={archived ? "button button-secondary" : "button button-danger"}>{busy ? <LoaderCircle size={14} className="animate-spin" /> : archived ? <RotateCcw size={14} /> : <Archive size={14} />}{archived ? "Restore" : "Archive"}</button></div>;
}
