"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { ArrowLeft, Check, ImagePlus, LoaderCircle } from "lucide-react";
import Link from "next/link";
import { createProductAction, updateProductAction } from "@/features/catalog/actions";

type Option = { id: string; name: string };
type ProductValues = {
  title: string; slug: string; baseSku: string; categoryId: string; brandId: string; description: string;
  sellingPrice: string; discountPrice: string; currentCost: string; primaryImageUrl: string; status: "ACTIVE" | "INACTIVE"; version?: number;
};

type ProductFormProps = {
  mode: "create" | "edit";
  productId?: string;
  initial?: Partial<ProductValues>;
  categories: Option[];
  brands: Option[];
  canViewCosts: boolean;
};

export function ProductForm({ mode, productId, initial, categories, brands, canViewCosts }: ProductFormProps) {
  const router = useRouter();
  const [busy, startTransition] = useTransition();
  const [message, setMessage] = useState("");
  const [values, setValues] = useState<ProductValues>({
    title: initial?.title ?? "", slug: initial?.slug ?? "", baseSku: initial?.baseSku ?? "", categoryId: initial?.categoryId ?? "", brandId: initial?.brandId ?? "",
    description: initial?.description ?? "", sellingPrice: initial?.sellingPrice ?? "", discountPrice: initial?.discountPrice ?? "", currentCost: initial?.currentCost ?? "",
    primaryImageUrl: initial?.primaryImageUrl ?? "", status: initial?.status ?? "ACTIVE", version: initial?.version,
  });
  function set<K extends keyof ProductValues>(key: K, value: ProductValues[K]) { setValues((current) => ({ ...current, [key]: value })); }
  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault(); setMessage("");
    startTransition(async () => {
      const result = mode === "create" ? await createProductAction(values) : await updateProductAction(productId ?? "", values);
      setMessage(result.message);
      if (result.ok) { const savedId = "id" in result ? result.id : undefined; router.push(savedId ? `/products/${savedId}` : "/products"); router.refresh(); }
    });
  }
  return (
    <form onSubmit={submit} className="space-y-4">
      <div className="card form-section">
        <h2 className="form-section-title">Basic information</h2><p className="form-section-desc">The product record and its first Default variant are saved together.</p>
        <div className="form-grid">
          <div><label className="field-label" htmlFor="title">Product title <span className="text-rose-500">*</span></label><input id="title" className="field" value={values.title} onChange={(e) => set("title", e.target.value)} required maxLength={150} placeholder="e.g. Everyday leather tote" /></div>
          <div><label className="field-label" htmlFor="baseSku">Base SKU <span className="text-rose-500">*</span></label><input id="baseSku" className="field uppercase" value={values.baseSku} onChange={(e) => set("baseSku", e.target.value.toUpperCase())} required maxLength={80} placeholder="BAG-014" /></div>
          <div><label className="field-label" htmlFor="slug">Slug <span className="text-slate-400">(optional)</span></label><input id="slug" className="field" value={values.slug} onChange={(e) => set("slug", e.target.value)} placeholder="generated-from-title" /></div>
          <div><label className="field-label" htmlFor="status">Status</label><select id="status" className="select-field" value={values.status} onChange={(e) => set("status", e.target.value as ProductValues["status"])}><option value="ACTIVE">Active</option><option value="INACTIVE">Inactive</option></select></div>
          <div><label className="field-label" htmlFor="category">Category</label><select id="category" className="select-field" value={values.categoryId} onChange={(e) => set("categoryId", e.target.value)}><option value="">Uncategorised</option>{categories.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></div>
          <div><label className="field-label" htmlFor="brand">Brand</label><select id="brand" className="select-field" value={values.brandId} onChange={(e) => set("brandId", e.target.value)}><option value="">No brand</option>{brands.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></div>
          <div className="col-span-full"><label className="field-label" htmlFor="description">Description</label><textarea id="description" className="textarea-field min-h-[96px] py-3" value={values.description} onChange={(e) => set("description", e.target.value)} maxLength={5000} placeholder="Product details for your team…" /></div>
        </div>
      </div>
      <div className="card form-section">
        <h2 className="form-section-title">Pricing &amp; manual current cost</h2><p className="form-section-desc">Current cost is maintained manually; receiving purchases never changes it.</p>
        <div className="form-grid">
          <div><label className="field-label" htmlFor="sellingPrice">Selling price (BDT) <span className="text-rose-500">*</span></label><input id="sellingPrice" className="field" type="number" inputMode="decimal" min="0.01" step="0.01" value={values.sellingPrice} onChange={(e) => set("sellingPrice", e.target.value)} required /></div>
          <div><label className="field-label" htmlFor="discountPrice">Discount price (BDT)</label><input id="discountPrice" className="field" type="number" inputMode="decimal" min="0" step="0.01" value={values.discountPrice} onChange={(e) => set("discountPrice", e.target.value)} /><div className="field-hint">Must be lower than the selling price.</div></div>
          {canViewCosts ? <div><label className="field-label" htmlFor="currentCost">Current cost (BDT)</label><input id="currentCost" className="field" type="number" inputMode="decimal" min="0" step="0.01" value={values.currentCost} onChange={(e) => set("currentCost", e.target.value)} /><div className="field-hint">Optional. This is not calculated from purchases or receipts.</div></div> : <div className="banner col-span-full">Current cost is hidden because your role does not include costs.view.</div>}
          {canViewCosts ? <div><label className="field-label" htmlFor="costReason">Cost change reason</label><input id="costReason" className="field" value={(values as ProductValues & { costReason?: string }).costReason ?? ""} onChange={(e) => setValues((current) => ({ ...current, costReason: e.target.value } as ProductValues))} placeholder="Optional for the initial cost" /></div> : null}
        </div>
      </div>
      <div className="card form-section">
        <h2 className="form-section-title">Images</h2><p className="form-section-desc">Add a primary HTTP(S) image URL. Image upload and gallery ordering can be configured with a storage provider.</p>
        <div className="form-grid">
          <div className="col-span-full"><label className="field-label" htmlFor="image">Primary image URL</label><div className="relative"><ImagePlus size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" /><input id="image" className="field !pl-10" type="url" value={values.primaryImageUrl} onChange={(e) => set("primaryImageUrl", e.target.value)} placeholder="https://…" /></div></div>
        </div>
      </div>
      {message ? <div role="status" className={`banner ${message.toLowerCase().includes("created") || message.toLowerCase().includes("updated") ? "" : "banner-error"}`}>{message}</div> : null}
      <div className="sticky bottom-3 z-10 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white/95 p-3 shadow-soft backdrop-blur">
        <Link href="/products" className="button button-quiet"><ArrowLeft size={15} />Cancel</Link>
        <button className="button button-primary min-w-[150px]" type="submit" disabled={busy}>{busy ? <LoaderCircle size={15} className="animate-spin" /> : <Check size={15} />}{busy ? "Saving…" : mode === "create" ? "Save product" : "Save changes"}</button>
      </div>
    </form>
  );
}
