"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { LoaderCircle, Save } from "lucide-react";
import { createSupplierAction, updateSupplierAction } from "@/features/suppliers/actions";

type SupplierDraft = {
  id?: string;
  name: string;
  contactPerson: string;
  phone: string;
  email: string;
  address: string;
  note: string;
  status: "ACTIVE" | "INACTIVE" | "ARCHIVED";
};

const emptySupplier: SupplierDraft = { name: "", contactPerson: "", phone: "", email: "", address: "", note: "", status: "ACTIVE" };

export function SupplierForm({ initial }: { initial?: SupplierDraft }) {
  const router = useRouter();
  const [values, setValues] = useState<SupplierDraft>(initial ?? emptySupplier);
  const [message, setMessage] = useState("");
  const [busy, startTransition] = useTransition();

  function set<K extends keyof SupplierDraft>(key: K, value: SupplierDraft[K]) {
    setValues((current) => ({ ...current, [key]: value }));
  }

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setMessage("");
    startTransition(async () => {
      const { id, ...input } = values;
      const result = id ? await updateSupplierAction(id, input) : await createSupplierAction(input);
      setMessage(result.message);
      if (result.ok && result.id) {
        router.push(`/suppliers/${result.id}`);
        router.refresh();
      }
    });
  }

  return <form onSubmit={submit} className="card form-section space-y-5">
    <div>
      <h2 className="form-section-title">Supplier information</h2>
      <p className="form-section-desc">Keep contact details current. Supplier records are archived rather than deleted so existing purchases remain traceable.</p>
    </div>
    <div className="form-grid">
      <div><label className="field-label" htmlFor="supplierName">Supplier name <span className="text-rose-500">*</span></label><input id="supplierName" className="field" required minLength={2} maxLength={150} value={values.name} onChange={(event) => set("name", event.target.value)} /></div>
      <div><label className="field-label" htmlFor="contactPerson">Contact person</label><input id="contactPerson" className="field" maxLength={150} value={values.contactPerson} onChange={(event) => set("contactPerson", event.target.value)} /></div>
      <div><label className="field-label" htmlFor="supplierPhone">Phone</label><input id="supplierPhone" className="field" type="tel" maxLength={32} value={values.phone} onChange={(event) => set("phone", event.target.value)} placeholder="Optional" /></div>
      <div><label className="field-label" htmlFor="supplierEmail">Email</label><input id="supplierEmail" className="field" type="email" maxLength={191} value={values.email} onChange={(event) => set("email", event.target.value)} placeholder="Optional" /></div>
      <div><label className="field-label" htmlFor="supplierStatus">Status</label><select id="supplierStatus" className="select-field" value={values.status} onChange={(event) => set("status", event.target.value as SupplierDraft["status"])}><option value="ACTIVE">Active</option><option value="INACTIVE">Inactive</option><option value="ARCHIVED">Archived</option></select></div>
      <div className="col-span-full"><label className="field-label" htmlFor="supplierAddress">Address</label><textarea id="supplierAddress" className="textarea-field min-h-[80px] py-3" maxLength={5000} value={values.address} onChange={(event) => set("address", event.target.value)} /></div>
      <div className="col-span-full"><label className="field-label" htmlFor="supplierNote">Internal note</label><textarea id="supplierNote" className="textarea-field min-h-[80px] py-3" maxLength={5000} value={values.note} onChange={(event) => set("note", event.target.value)} /></div>
    </div>
    {message ? <p role="status" className="banner banner-warning">{message}</p> : null}
    <div className="flex flex-wrap justify-end gap-2 border-t border-slate-100 pt-4"><button type="button" className="button button-secondary" onClick={() => router.back()} disabled={busy}>Cancel</button><button type="submit" className="button button-primary" disabled={busy}>{busy ? <LoaderCircle size={15} className="animate-spin" /> : <Save size={15} />}{initial ? "Save changes" : "Add supplier"}</button></div>
  </form>;
}
