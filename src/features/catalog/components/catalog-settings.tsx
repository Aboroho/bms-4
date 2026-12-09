"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Archive, Edit3, LoaderCircle, Plus, Save, Trash2, X } from "lucide-react";
import { deleteCatalogAttributeAction, deleteCatalogAttributeValueAction, deleteCatalogBrandAction, deleteCatalogCategoryAction, saveCatalogAttributeAction, saveCatalogAttributeValueAction, saveCatalogBrandAction, saveCatalogCategoryAction } from "@/features/catalog/settings-actions";
import type { getCatalogSettings } from "@/features/catalog/settings-queries";

type SettingsData = Awaited<ReturnType<typeof getCatalogSettings>>;
type Category = SettingsData["categories"][number];
type Brand = SettingsData["brands"][number];
type Attribute = SettingsData["attributes"][number];
type AttributeValue = Attribute["values"][number];
type Editor = { type: "category" | "brand" | "attribute" | "value"; id?: string; parentId?: string } | null;

export function CatalogSettings({ data }: { data: SettingsData }) {
  const router = useRouter();
  const [tab, setTab] = useState<"attributes" | "categories" | "brands">("attributes");
  const [editor, setEditor] = useState<Editor>(null);
  const [busy, startTransition] = useTransition();
  const [notice, setNotice] = useState("");
  const [name, setName] = useState("");
  const [code, setCode] = useState("");
  const [categoryParent, setCategoryParent] = useState("");
  const [description, setDescription] = useState("");
  const [attributeId, setAttributeId] = useState("");
  const [sortOrder, setSortOrder] = useState(0);

  function openEditor(next: NonNullable<Editor>) {
    setEditor(next);
    setNotice("");
    const attribute = next.type === "attribute" ? data.attributes.find((item) => item.id === next.id) : undefined;
    const value = next.type === "value" ? data.attributes.flatMap((item) => item.values.map((option) => ({ ...option, attributeId: item.id }))).find((item) => item.id === next.id) : undefined;
    const category = next.type === "category" ? data.categories.find((item) => item.id === next.id) : undefined;
    const brand = next.type === "brand" ? data.brands.find((item) => item.id === next.id) : undefined;
    setName(attribute?.name ?? value?.value ?? category?.name ?? brand?.name ?? "");
    setCode(attribute?.code ?? value?.code ?? "");
    setCategoryParent(category?.parentId ?? next.parentId ?? "");
    setDescription(category?.description ?? "");
    setAttributeId(value?.attributeId ?? next.parentId ?? "");
    setSortOrder(value?.sortOrder ?? 0);
  }

  function closeEditor() { setEditor(null); setNotice(""); }

  function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editor) return;
    setNotice("");
    startTransition(async () => {
      let result: { ok: boolean; message: string };
      if (editor.type === "category") result = await saveCatalogCategoryAction({ id: editor.id, name, parentId: categoryParent, description, status: data.categories.find((item) => item.id === editor.id)?.status ?? "ACTIVE" });
      else if (editor.type === "brand") result = await saveCatalogBrandAction({ id: editor.id, name, status: data.brands.find((item) => item.id === editor.id)?.status ?? "ACTIVE" });
      else if (editor.type === "attribute") result = await saveCatalogAttributeAction({ id: editor.id, name, code, status: data.attributes.find((item) => item.id === editor.id)?.status ?? "ACTIVE" });
      else result = await saveCatalogAttributeValueAction({ id: editor.id, attributeId, value: name, code, sortOrder, status: editor.id ? data.attributes.flatMap((item) => item.values).find((value) => value.id === editor.id)?.status ?? "ACTIVE" : "ACTIVE" });
      setNotice(result.message);
      if (result.ok) { setEditor(null); router.refresh(); }
    });
  }

  function toggleStatus(item: Category | Brand | Attribute | AttributeValue, type: "category" | "brand" | "attribute" | "value", parentId?: string) {
    const status = item.status === "ACTIVE" ? "INACTIVE" : "ACTIVE";
    const raw = type === "category" ? { id: item.id, name: (item as Category).name, parentId: (item as Category).parentId ?? "", description: (item as Category).description ?? "", status }
      : type === "brand" ? { id: item.id, name: (item as Brand).name, status }
        : type === "attribute" ? { id: item.id, name: (item as Attribute).name, code: (item as Attribute).code, status }
          : { id: item.id, attributeId: parentId, value: (item as AttributeValue).value, code: (item as AttributeValue).code, sortOrder: (item as AttributeValue).sortOrder, status };
    setNotice("");
    startTransition(async () => {
      const result = type === "category" ? await saveCatalogCategoryAction(raw)
        : type === "brand" ? await saveCatalogBrandAction(raw)
          : type === "attribute" ? await saveCatalogAttributeAction(raw)
            : await saveCatalogAttributeValueAction(raw);
      setNotice(result.message);
      if (result.ok) router.refresh();
    });
  }

  function remove(item: { id: string; name?: string; value?: string }, type: "category" | "brand" | "attribute" | "value") {
    const label = item.name ?? item.value ?? "this record";
    if (!window.confirm(`Delete “${label}”? This is only allowed when it is not used.`)) return;
    setNotice("");
    startTransition(async () => {
      const result = type === "category" ? await deleteCatalogCategoryAction(item.id)
        : type === "brand" ? await deleteCatalogBrandAction(item.id)
          : type === "attribute" ? await deleteCatalogAttributeAction(item.id)
            : await deleteCatalogAttributeValueAction(item.id);
      setNotice(result.message);
      if (result.ok) router.refresh();
    });
  }

  const descendants = (categoryId: string) => {
    const found = new Set([categoryId]);
    let changed = true;
    while (changed) {
      changed = false;
      for (const category of data.categories) if (category.parentId && found.has(category.parentId) && !found.has(category.id)) { found.add(category.id); changed = true; }
    }
    return found;
  };

  return <>
    <div className="mb-4 flex flex-wrap items-center justify-between gap-3"><nav aria-label="Catalog settings" className="flex gap-1 rounded-xl border border-slate-200 bg-white p-1">{(["attributes", "categories", "brands"] as const).map((item) => <button key={item} type="button" onClick={() => setTab(item)} className={`rounded-lg px-4 py-2 text-[11px] font-semibold capitalize ${tab === item ? "bg-[#e7f2e9] text-[#174b3a]" : "text-slate-500 hover:bg-slate-50"}`}>{item}</button>)}</nav><button className="button button-primary" type="button" onClick={() => openEditor({ type: tab === "attributes" ? "attribute" : tab === "categories" ? "category" : "brand" })}><Plus size={15} />Add {tab === "attributes" ? "attribute" : tab === "categories" ? "category" : "brand"}</button></div>
    {notice ? <div className={`banner mb-3 ${notice.toLowerCase().includes("could not") || notice.toLowerCase().includes("already") || notice.toLowerCase().includes("used") ? "banner-error" : ""}`} role="status">{notice}</div> : null}

    {tab === "attributes" ? <div className="space-y-4">{data.attributes.length ? data.attributes.map((attribute) => <section key={attribute.id} className="card overflow-hidden"><div className="flex flex-wrap items-center gap-3 border-b border-slate-100 px-4 py-4 sm:px-5"><div className="min-w-0 flex-1"><div className="flex flex-wrap items-center gap-2"><h2 className="text-[13px] font-bold text-[#293e32]">{attribute.name}</h2><span className="rounded-md bg-slate-50 px-2 py-1 font-mono text-[9px] text-slate-500">{attribute.code}</span><span className={`rounded-full px-2 py-1 text-[9px] font-semibold ${attribute.status === "ACTIVE" ? "bg-emerald-50 text-emerald-700" : "bg-slate-100 text-slate-500"}`}>{attribute.status}</span></div><div className="mt-1 text-[10px] text-slate-400">Used by {attribute._count.products} product(s) · {attribute.values.length} values</div></div><button className="button button-secondary !min-h-[34px] !px-3" type="button" onClick={() => openEditor({ type: "value", parentId: attribute.id })}><Plus size={13} />Add value</button><button className="button button-quiet !min-h-[34px] !px-3" type="button" onClick={() => openEditor({ type: "attribute", id: attribute.id })}><Edit3 size={13} />Edit</button><button className="button button-quiet !min-h-[34px] !px-3" type="button" onClick={() => toggleStatus(attribute, "attribute")}><Archive size={13} />{attribute.status === "ACTIVE" ? "Deactivate" : "Activate"}</button><button className="button button-danger !min-h-[34px] !px-3" type="button" disabled={busy || attribute._count.products > 0 || attribute.values.some((value) => value._count.variants > 0)} title={attribute._count.products || attribute.values.some((value) => value._count.variants) ? "This attribute is used by products or variants; deactivate it instead." : "Delete unused attribute"} onClick={() => remove(attribute, "attribute")}><Trash2 size={13} />Delete</button></div><div className="divide-y divide-slate-100">{attribute.values.length ? attribute.values.map((value) => <div key={value.id} className="flex flex-wrap items-center gap-3 px-4 py-3 sm:px-5"><div className="min-w-0 flex-1"><span className="text-[11px] font-semibold text-slate-700">{value.value}</span><span className="ml-2 rounded-md bg-slate-50 px-2 py-1 font-mono text-[9px] text-slate-500">{value.code}</span><span className={`ml-2 rounded-full px-2 py-1 text-[9px] font-semibold ${value.status === "ACTIVE" ? "bg-emerald-50 text-emerald-700" : "bg-slate-100 text-slate-500"}`}>{value.status}</span><span className="ml-2 text-[10px] text-slate-400">{value._count.variants} variant use(s)</span></div><button className="button button-quiet !min-h-[32px] !px-2.5" type="button" onClick={() => openEditor({ type: "value", id: value.id })}><Edit3 size={12} />Edit</button><button className="button button-quiet !min-h-[32px] !px-2.5" type="button" onClick={() => toggleStatus(value, "value", attribute.id)}><Archive size={12} />{value.status === "ACTIVE" ? "Deactivate" : "Activate"}</button><button className="button button-danger !min-h-[32px] !px-2.5" type="button" disabled={busy || value._count.variants > 0} title={value._count.variants ? "Value is used by variants; deactivate instead." : "Delete unused value"} onClick={() => remove(value, "value")}><Trash2 size={12} />Delete</button></div>) : <div className="px-5 py-6 text-center text-[10px] text-slate-400">No values added yet. Add values to generate variants.</div>}</div></section>) : <div className="card p-8 text-center text-[11px] text-slate-500">No attributes yet. Add an attribute such as Size, Color or Material.</div>}</div> : null}

    {tab === "categories" ? <div className="card overflow-hidden"><div className="table-wrap"><table className="data-table min-w-[820px]"><thead><tr><th>Category tree</th><th>Status</th><th>Products</th><th>Child categories</th><th>Actions</th></tr></thead><tbody>{data.categories.length ? data.categories.map((category) => { const blocked = category._count.products > 0 || category._count.children > 0; return <tr key={category.id}><td><div className="font-semibold text-slate-700">{category.path.join(" / ")}</div>{category.description ? <div className="cell-secondary">{category.description}</div> : null}</td><td><span className={`rounded-full px-2.5 py-1 text-[9px] font-semibold ${category.status === "ACTIVE" ? "bg-emerald-50 text-emerald-700" : "bg-slate-100 text-slate-500"}`}>{category.status}</span></td><td>{category._count.products}</td><td>{category._count.children}</td><td><div className="flex gap-1"><button className="button button-quiet !min-h-[32px] !px-2.5" type="button" onClick={() => openEditor({ type: "category", id: category.id })}><Edit3 size={12} />Edit / move</button><button className="button button-quiet !min-h-[32px] !px-2.5" type="button" onClick={() => toggleStatus(category, "category")}><Archive size={12} />{category.status === "ACTIVE" ? "Deactivate" : "Activate"}</button><button className="button button-danger !min-h-[32px] !px-2.5" type="button" disabled={busy || blocked} title={blocked ? "Category is used or has children; deactivate it instead." : "Delete unused category"} onClick={() => remove(category, "category")}><Trash2 size={12} />Delete</button></div></td></tr>; }) : <tr><td colSpan={5} className="py-8 text-center text-slate-400">No categories have been created.</td></tr>}</tbody></table></div></div> : null}

    {tab === "brands" ? <div className="card overflow-hidden"><div className="table-wrap"><table className="data-table min-w-[720px]"><thead><tr><th>Brand</th><th>Status</th><th>Products</th><th>Actions</th></tr></thead><tbody>{data.brands.length ? data.brands.map((brand) => <tr key={brand.id}><td className="font-semibold text-slate-700">{brand.name}</td><td><span className={`rounded-full px-2.5 py-1 text-[9px] font-semibold ${brand.status === "ACTIVE" ? "bg-emerald-50 text-emerald-700" : "bg-slate-100 text-slate-500"}`}>{brand.status}</span></td><td>{brand._count.products}</td><td><div className="flex gap-1"><button className="button button-quiet !min-h-[32px] !px-2.5" type="button" onClick={() => openEditor({ type: "brand", id: brand.id })}><Edit3 size={12} />Edit</button><button className="button button-quiet !min-h-[32px] !px-2.5" type="button" onClick={() => toggleStatus(brand, "brand")}><Archive size={12} />{brand.status === "ACTIVE" ? "Deactivate" : "Activate"}</button><button className="button button-danger !min-h-[32px] !px-2.5" type="button" disabled={busy || brand._count.products > 0} title={brand._count.products ? "Brand is assigned to products; deactivate it instead." : "Delete unused brand"} onClick={() => remove(brand, "brand")}><Trash2 size={12} />Delete</button></div></td></tr>) : <tr><td colSpan={4} className="py-8 text-center text-slate-400">No brands have been created.</td></tr>}</tbody></table></div></div> : null}

    {editor ? <div className="fixed inset-0 z-[80] grid place-items-center bg-slate-950/45 p-4"><form className="w-full max-w-lg rounded-2xl bg-white p-5 shadow-2xl" onSubmit={save}><div className="flex items-start justify-between gap-3"><div><h2 className="text-[15px] font-bold text-[#24392d]">{editor.id ? "Edit" : "Add"} {editor.type === "value" ? "attribute value" : editor.type}</h2><p className="mt-1 text-[11px] text-slate-500">Catalog changes are recorded and used values are protected from deletion.</p></div><button className="icon-button !min-h-8 !min-w-8" type="button" aria-label="Close" onClick={closeEditor}><X size={15} /></button></div>
      {editor.type === "category" ? <div className="mt-4 space-y-3"><label className="block"><span className="field-label">Category name</span><input className="field" maxLength={100} required value={name} onChange={(event) => setName(event.target.value)} /></label><label className="block"><span className="field-label">Parent category</span><select className="select-field" value={categoryParent} onChange={(event) => setCategoryParent(event.target.value)}><option value="">Top-level category</option>{data.categories.filter((category) => category.status === "ACTIVE" && (!editor.id || !descendants(editor.id).has(category.id))).map((category) => <option key={category.id} value={category.id}>{category.path.join(" / ")}</option>)}</select><div className="field-hint">A category cannot be moved under itself or one of its descendants.</div></label><label className="block"><span className="field-label">Description</span><textarea className="textarea-field min-h-20 py-3" maxLength={2000} value={description} onChange={(event) => setDescription(event.target.value)} /></label></div> : null}
      {editor.type === "brand" ? <label className="mt-4 block"><span className="field-label">Brand name</span><input className="field" maxLength={100} required value={name} onChange={(event) => setName(event.target.value)} /></label> : null}
      {editor.type === "attribute" ? <div className="mt-4 grid grid-cols-2 gap-3"><label><span className="field-label">Attribute name</span><input className="field" maxLength={100} required value={name} onChange={(event) => setName(event.target.value)} /></label><label><span className="field-label">Code</span><input className="field font-mono uppercase" maxLength={32} required value={code} onChange={(event) => setCode(event.target.value.toUpperCase())} placeholder="COLOR" /></label></div> : null}
      {editor.type === "value" ? <div className="mt-4 grid grid-cols-2 gap-3"><label className="col-span-full"><span className="field-label">Attribute</span><select className="select-field" value={attributeId} disabled={Boolean(editor.id)} required onChange={(event) => setAttributeId(event.target.value)}><option value="">Choose attribute</option>{data.attributes.filter((attribute) => attribute.status === "ACTIVE" || attribute.id === attributeId).map((attribute) => <option key={attribute.id} value={attribute.id}>{attribute.name}</option>)}</select></label><label><span className="field-label">Value</span><input className="field" maxLength={100} required value={name} onChange={(event) => setName(event.target.value)} /></label><label><span className="field-label">SKU code</span><input className="field font-mono uppercase" maxLength={32} required value={code} onChange={(event) => setCode(event.target.value.toUpperCase())} placeholder="RED" /></label><label><span className="field-label">Sort order</span><input className="field" type="number" min="0" max="100000" value={sortOrder} onChange={(event) => setSortOrder(Number(event.target.value) || 0)} /></label></div> : null}
      {notice ? <div className={`mt-3 banner ${notice.toLowerCase().includes("could not") || notice.toLowerCase().includes("already") ? "banner-error" : ""}`} role="status">{notice}</div> : null}
      <div className="mt-5 flex justify-end gap-2"><button className="button button-quiet" type="button" disabled={busy} onClick={closeEditor}>Cancel</button><button className="button button-primary" type="submit" disabled={busy}>{busy ? <LoaderCircle size={14} className="animate-spin" /> : <Save size={14} />}Save</button></div>
    </form></div> : null}
  </>;
}
