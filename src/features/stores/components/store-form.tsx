"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { LoaderCircle, Save } from "lucide-react";
import { createStoreAction, updateStoreAction } from "@/features/stores/management-actions";

type StoreDraft = {
  id?: string;
  code: string;
  name: string;
  type: "STORE" | "WAREHOUSE";
  address: string;
  phone: string;
  status: "ACTIVE" | "INACTIVE" | "ARCHIVED";
};

const emptyStore: StoreDraft = { code: "", name: "", type: "STORE", address: "", phone: "", status: "ACTIVE" };

export function StoreForm({ initial }: { initial?: StoreDraft }) {
  const router = useRouter();
  const [values, setValues] = useState<StoreDraft>(initial ?? emptyStore);
  const [message, setMessage] = useState("");
  const [busy, startTransition] = useTransition();

  function set<K extends keyof StoreDraft>(key: K, value: StoreDraft[K]) {
    setValues((current) => ({ ...current, [key]: value }));
  }

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setMessage("");
    startTransition(async () => {
      const { id, ...input } = values;
      const result = id ? await updateStoreAction(id, input) : await createStoreAction(input);
      setMessage(result.message);
      if (result.ok && result.id) {
        router.push(`/admin/stores/${result.id}`);
        router.refresh();
      }
    });
  }

  return <form onSubmit={submit} className="card form-section space-y-5">
    <div><h2 className="form-section-title">Store setup</h2><p className="form-section-desc">Store codes identify transactions. Inactive and archived stores remain in historical records but are excluded from new operational selections.</p></div>
    <div className="form-grid">
      <div><label className="field-label" htmlFor="storeCode">Store code <span className="text-rose-500">*</span></label><input id="storeCode" className="field uppercase" required minLength={2} maxLength={32} pattern="[A-Za-z0-9_-]+" value={values.code} onChange={(event) => set("code", event.target.value)} placeholder="BOGURA-01" /></div>
      <div><label className="field-label" htmlFor="storeName">Store name <span className="text-rose-500">*</span></label><input id="storeName" className="field" required minLength={2} maxLength={150} value={values.name} onChange={(event) => set("name", event.target.value)} placeholder="Bogura showroom" /></div>
      <div><label className="field-label" htmlFor="storeType">Location type</label><select id="storeType" className="select-field" value={values.type} onChange={(event) => set("type", event.target.value as StoreDraft["type"])}><option value="STORE">Retail store</option><option value="WAREHOUSE">Warehouse</option></select></div>
      <div><label className="field-label" htmlFor="storeStatus">Status</label><select id="storeStatus" className="select-field" value={values.status} onChange={(event) => set("status", event.target.value as StoreDraft["status"])}><option value="ACTIVE">Active</option><option value="INACTIVE">Inactive</option><option value="ARCHIVED">Archived</option></select></div>
      <div><label className="field-label" htmlFor="storePhone">Phone</label><input id="storePhone" className="field" type="tel" maxLength={32} value={values.phone} onChange={(event) => set("phone", event.target.value)} /></div>
      <div className="col-span-full"><label className="field-label" htmlFor="storeAddress">Address</label><textarea id="storeAddress" className="textarea-field min-h-[80px] py-3" maxLength={5000} value={values.address} onChange={(event) => set("address", event.target.value)} /></div>
    </div>
    {message ? <p role="status" className="banner banner-warning">{message}</p> : null}
    <div className="flex flex-wrap justify-end gap-2 border-t border-slate-100 pt-4"><button type="button" className="button button-secondary" onClick={() => router.back()} disabled={busy}>Cancel</button><button type="submit" className="button button-primary" disabled={busy}>{busy ? <LoaderCircle size={15} className="animate-spin" /> : <Save size={15} />}{initial ? "Save changes" : "Add store"}</button></div>
  </form>;
}
