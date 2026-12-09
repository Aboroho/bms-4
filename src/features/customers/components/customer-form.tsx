"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { LoaderCircle, Save } from "lucide-react";
import { createCustomerAction, updateCustomerAction } from "@/features/customers/actions";

type StoreOption = { id: string; code: string; name: string };
type CustomerDraft = {
  id?: string;
  version?: number;
  name: string;
  phone: string;
  alternatePhone: string;
  note: string;
  addressLabel: string;
  addressLine: string;
  district: string;
  area: string;
};

const blankCustomer: CustomerDraft = { name: "", phone: "", alternatePhone: "", note: "", addressLabel: "", addressLine: "", district: "", area: "" };

export function CustomerForm({ stores, defaultStoreId, initial }: { stores: StoreOption[]; defaultStoreId: string; initial?: CustomerDraft }) {
  const router = useRouter();
  const [storeId, setStoreId] = useState(defaultStoreId || stores[0]?.id || "");
  const [values, setValues] = useState<CustomerDraft>(initial ?? blankCustomer);
  const [message, setMessage] = useState("");
  const [busy, startTransition] = useTransition();

  function set<K extends keyof CustomerDraft>(key: K, value: CustomerDraft[K]) {
    setValues((current) => ({ ...current, [key]: value }));
  }

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setMessage("");
    startTransition(async () => {
      const { id, version, ...fields } = values;
      const result = id
        ? await updateCustomerAction(id, { ...fields, version: version ?? 0 })
        : await createCustomerAction({ ...fields, storeId });
      setMessage(result.message);
      if (result.ok && result.id) {
        router.push(`/customers/${result.id}`);
        router.refresh();
      }
    });
  }

  return <form onSubmit={submit} className="card form-section space-y-5">
    <div><h2 className="form-section-title">Customer profile</h2><p className="form-section-desc">Phone numbers are normalized for matching. This form never merges customers; select a match deliberately when creating an order.</p></div>
    {!initial ? <div><label className="field-label" htmlFor="homeStore">Home store <span className="text-rose-500">*</span></label><select id="homeStore" className="select-field" value={storeId} onChange={(event) => setStoreId(event.target.value)} required>{stores.map((store) => <option key={store.id} value={store.id}>{store.name}</option>)}</select></div> : null}
    <div className="form-grid">
      <div><label className="field-label" htmlFor="customerName">Full name <span className="text-rose-500">*</span></label><input id="customerName" className="field" required minLength={2} maxLength={150} value={values.name} onChange={(event) => set("name", event.target.value)} /></div>
      <div><label className="field-label" htmlFor="customerPhone">Primary phone</label><input id="customerPhone" className="field" type="tel" maxLength={32} value={values.phone} onChange={(event) => set("phone", event.target.value)} placeholder="01XXXXXXXXX or +880…" /></div>
      <div><label className="field-label" htmlFor="customerAltPhone">Alternative phone</label><input id="customerAltPhone" className="field" type="tel" maxLength={32} value={values.alternatePhone} onChange={(event) => set("alternatePhone", event.target.value)} placeholder="Optional" /></div>
      <div><label className="field-label" htmlFor="addressLabel">Address label</label><input id="addressLabel" className="field" maxLength={80} value={values.addressLabel} onChange={(event) => set("addressLabel", event.target.value)} placeholder="Home, office…" /></div>
      <div className="col-span-full"><label className="field-label" htmlFor="addressLine">Address</label><textarea id="addressLine" className="textarea-field min-h-[80px] py-3" maxLength={2000} value={values.addressLine} onChange={(event) => set("addressLine", event.target.value)} placeholder="House, road, area and delivery details" /></div>
      <div><label className="field-label" htmlFor="district">District</label><input id="district" className="field" maxLength={100} value={values.district} onChange={(event) => set("district", event.target.value)} placeholder="Required when an address is entered" /></div>
      <div><label className="field-label" htmlFor="area">Area / upazila</label><input id="area" className="field" maxLength={100} value={values.area} onChange={(event) => set("area", event.target.value)} /></div>
      <div className="col-span-full"><label className="field-label" htmlFor="customerNote">Internal note</label><textarea id="customerNote" className="textarea-field min-h-[80px] py-3" maxLength={5000} value={values.note} onChange={(event) => set("note", event.target.value)} /></div>
    </div>
    {message ? <p role="status" className="banner banner-warning">{message}</p> : null}
    <div className="flex flex-wrap justify-end gap-2 border-t border-slate-100 pt-4"><button type="button" className="button button-secondary" onClick={() => router.back()} disabled={busy}>Cancel</button><button type="submit" className="button button-primary" disabled={busy || (!initial && !storeId)}>{busy ? <LoaderCircle size={15} className="animate-spin" /> : <Save size={15} />}{initial ? "Save changes" : "Add customer"}</button></div>
  </form>;
}
