"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Check, ImagePlus, LoaderCircle, RotateCcw, Settings2, Trash2, X } from "lucide-react";
import { updateVariantAction } from "@/features/catalog/actions";
import { formatBDT } from "@/lib/money";
import { generatedVariantSku } from "@/features/catalog/sku";

export type AttributeOption = { id: string; name: string; code: string; status?: string; values: { id: string; value: string; code: string; status?: string }[] };
export type VariantDraft = {
  id?: string;
  version?: number;
  sku: string;
  skuManual: boolean;
  label: string;
  attributeValueIds: string[];
  sellingPrice: string;
  discountPrice: string;
  costMode: "INHERIT" | "OVERRIDE";
  currentCost: string;
  imageUrl: string;
  status: "ACTIVE" | "INACTIVE";
};
export type VariantDetail = {
  id: string;
  version: number;
  effectiveCost: string | null;
  hasTransactionHistory: boolean;
  storeStock: { storeId: string; storeName: string; storeCode: string; onHand: number; reserved: number; available: number; pendingInspection: number; damaged: number }[];
  costEvents: { id: string; previous: string | null; next: string | null; reason: string | null; actor: string; changedAt: Date | string }[];
};

type Props = {
  attributes: AttributeOption[];
  variants: VariantDraft[];
  attributeIds: string[];
  selectedValues: Record<string, string[]>;
  baseSku: string;
  baseSellingPrice: string;
  baseDiscountPrice: string;
  mode: "create" | "edit";
  productId?: string;
  canViewCosts: boolean;
  canViewInventory: boolean;
  canEdit: boolean;
  canOpenDrawer?: boolean;
  variantDetails?: VariantDetail[];
  onVariantsChange: (next: VariantDraft[]) => void;
  onAttributeIdsChange: (next: string[]) => void;
  onSelectedValuesChange: (next: Record<string, string[]>) => void;
  onCostReasonChange: (reason: string) => void;
};

function combinationKey(ids: readonly string[]) { return [...ids].sort().join("|"); }

function displayAttributes(ids: string[], attributes: AttributeOption[]) {
  const values = new Map(attributes.flatMap((attribute) => attribute.values.map((value) => [value.id, `${attribute.name}: ${value.value}`] as const)));
  return ids.map((id) => values.get(id) ?? id).join(" · ");
}

async function uploadImage(file: File) {
  const form = new FormData();
  form.set("file", file);
  const response = await fetch("/api/catalog/images", { method: "POST", body: form });
  const payload = await response.json() as { url?: string; message?: string };
  if (!response.ok || !payload.url) throw new Error(payload.message ?? "Image upload failed.");
  return payload.url;
}

async function checkSku(value: string, productId?: string) {
  const params = new URLSearchParams({ type: "sku", value });
  if (productId) params.set("productId", productId);
  const response = await fetch(`/api/catalog/check?${params.toString()}`, { cache: "no-store" });
  const result = await response.json() as { available?: boolean; message?: string };
  if (!response.ok) throw new Error(result.message ?? "Could not check this SKU.");
  return Boolean(result.available);
}

export function VariantBuilder({ attributes, variants, attributeIds, selectedValues, baseSku, baseSellingPrice, baseDiscountPrice, mode, productId, canViewCosts, canViewInventory, canEdit, canOpenDrawer = canEdit, variantDetails = [], onVariantsChange, onAttributeIdsChange, onSelectedValuesChange, onCostReasonChange }: Props) {
  const router = useRouter();
  const [selectedKeys, setSelectedKeys] = useState<string[]>([]);
  const [builderError, setBuilderError] = useState("");
  const [bulkSelling, setBulkSelling] = useState("");
  const [bulkDiscount, setBulkDiscount] = useState("");
  const [bulkCost, setBulkCost] = useState("");
  const [bulkStatus, setBulkStatus] = useState<"ACTIVE" | "INACTIVE">("ACTIVE");
  const [imageTarget, setImageTarget] = useState<string | null>(null);
  const [imageDraft, setImageDraft] = useState("");
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState("");
  const [skuChecks, setSkuChecks] = useState<Record<string, "checking" | "available" | "taken" | "error">>({});
  const [drawer, setDrawer] = useState<VariantDraft | null>(null);
  const [drawerMessage, setDrawerMessage] = useState("");
  const [drawerBusy, startDrawerTransition] = useTransition();

  const activeAttributeIds = attributeIds.filter((id) => attributes.some((attribute) => attribute.id === id));
  const selectedVariantDetails = drawer?.id ? variantDetails.find((detail) => detail.id === drawer.id) : undefined;

  function makeCombinationVariants(nextAttributeIds: string[], nextSelectedValues: Record<string, string[]>, current: VariantDraft[]) {
    setBuilderError("");
    if (!nextAttributeIds.length) {
      const prior = current.find((variant) => variant.attributeValueIds.length === 0);
      const next: VariantDraft = prior
        ? { ...prior, label: "Default", attributeValueIds: [], sku: prior.skuManual ? prior.sku : generatedVariantSku(baseSku, [], attributes) }
        : { sku: generatedVariantSku(baseSku, [], attributes), skuManual: false, label: "Default", attributeValueIds: [], sellingPrice: "", discountPrice: "", costMode: "INHERIT", currentCost: "", imageUrl: "", status: "ACTIVE" };
      return [next];
    }
    const choices = nextAttributeIds.map((id) => nextSelectedValues[id] ?? []);
    if (choices.some((values) => values.length === 0)) {
      setBuilderError("Select at least one value for every selected attribute to generate combinations.");
      return current;
    }
    const combinationCount = choices.reduce((total, values) => total * values.length, 1);
    if (combinationCount > 500) {
      setBuilderError(`These selections create ${combinationCount.toLocaleString()} variants. Choose combinations that total 500 or fewer.`);
      return null;
    }
    const combinations: string[][] = [];
    function build(depth: number, prefix: string[]) {
      if (depth === choices.length) { combinations.push(prefix); return; }
      for (const valueId of choices[depth] ?? []) build(depth + 1, [...prefix, valueId]);
    }
    build(0, []);
    const previous = new Map(current.map((variant) => [combinationKey(variant.attributeValueIds), variant]));
    return combinations.map((valueIds) => {
      const key = combinationKey(valueIds);
      const exact = previous.get(key);
      const prior = exact ?? current
        .map((variant) => ({ variant, overlap: variant.attributeValueIds.filter((id) => valueIds.includes(id)).length }))
        .filter(({ overlap, variant }) => overlap > 0 && variant.attributeValueIds.length > 0)
        .sort((a, b) => b.overlap - a.overlap)[0]?.variant;
      const label = displayAttributes(valueIds, attributes).replaceAll(": ", " ").replaceAll(" · ", " / ");
      return prior
        ? { ...prior, id: exact ? prior.id : undefined, version: exact ? prior.version : undefined, label: label || "Default", attributeValueIds: valueIds, sku: exact && prior.skuManual ? prior.sku : generatedVariantSku(baseSku, valueIds, attributes), skuManual: Boolean(exact && prior.skuManual) }
        : { sku: generatedVariantSku(baseSku, valueIds, attributes), skuManual: false, label: label || "Default", attributeValueIds: valueIds, sellingPrice: "", discountPrice: "", costMode: "INHERIT" as const, currentCost: "", imageUrl: "", status: "ACTIVE" as const };
    });
  }

  function changeAttributes(nextIds: string[]) {
    const nextSelected = Object.fromEntries(nextIds.map((id) => [id, selectedValues[id] ?? []]));
    const nextVariants = makeCombinationVariants(nextIds, nextSelected, variants);
    if (nextVariants === null) return;
    onAttributeIdsChange(nextIds);
    onSelectedValuesChange(nextSelected);
    onVariantsChange(nextVariants);
  }

  function changeValues(attributeId: string, valueId: string, checked: boolean) {
    const currentIds = selectedValues[attributeId] ?? [];
    const value = attributes.find((attribute) => attribute.id === attributeId)?.values.find((option) => option.id === valueId);
    if (checked && value?.status !== "ACTIVE") return;
    const nextIds = checked ? [...new Set([...currentIds, valueId])] : currentIds.filter((id) => id !== valueId);
    const nextSelected = { ...selectedValues, [attributeId]: nextIds };
    const nextVariants = makeCombinationVariants(activeAttributeIds, nextSelected, variants);
    if (nextVariants === null) return;
    onSelectedValuesChange(nextSelected);
    onVariantsChange(nextVariants);
  }

  function updateVariant(key: string, updater: (variant: VariantDraft) => VariantDraft) {
    onVariantsChange(variants.map((variant) => combinationKey(variant.attributeValueIds) === key ? updater(variant) : variant));
  }

  function checkRowSku(key: string, sku: string) {
    const normalized = sku.trim().toUpperCase();
    if (!normalized) return;
    const duplicated = variants.some((variant) => combinationKey(variant.attributeValueIds) !== key && variant.sku.trim().toUpperCase() === normalized);
    if (duplicated) { setSkuChecks((current) => ({ ...current, [key]: "taken" })); return; }
    setSkuChecks((current) => ({ ...current, [key]: "checking" }));
    void checkSku(normalized, productId).then((available) => setSkuChecks((current) => ({ ...current, [key]: available ? "available" : "taken" }))).catch(() => setSkuChecks((current) => ({ ...current, [key]: "error" })));
  }

  function applyBulk() {
    if (!selectedKeys.length) return;
    onVariantsChange(variants.map((variant) => {
      if (!selectedKeys.includes(combinationKey(variant.attributeValueIds))) return variant;
      return {
        ...variant,
        ...(bulkSelling ? { sellingPrice: bulkSelling } : {}),
        ...(bulkDiscount ? { discountPrice: bulkDiscount } : {}),
        ...(canViewCosts && bulkCost ? { costMode: "OVERRIDE" as const, currentCost: bulkCost } : {}),
        status: bulkStatus,
      };
    }));
  }

  function resetInherited() {
    onVariantsChange(variants.map((variant) => selectedKeys.includes(combinationKey(variant.attributeValueIds))
      ? { ...variant, sellingPrice: "", discountPrice: "", ...(canViewCosts ? { costMode: "INHERIT" as const, currentCost: "" } : {}) }
      : variant));
  }

  function removeSelected() {
    if (!selectedKeys.length) return;
    if (mode === "edit" && selectedKeys.some((key) => {
      const variant = variants.find((item) => combinationKey(item.attributeValueIds) === key);
      return Boolean(variant?.id && variantDetails.find((detail) => detail.id === variant.id)?.hasTransactionHistory);
    })) {
      setBuilderError("A variant with recorded history or stock will be retired instead of removed when you save.");
    }
    onVariantsChange(variants.flatMap((variant) => {
      if (!selectedKeys.includes(combinationKey(variant.attributeValueIds))) return [variant];
      const hasHistory = Boolean(variant.id && variantDetails.find((detail) => detail.id === variant.id)?.hasTransactionHistory);
      return hasHistory ? [{ ...variant, status: "INACTIVE" as const }] : [];
    }));
    setSelectedKeys([]);
  }

  async function openImageEditor(variant: VariantDraft) {
    setImageTarget(combinationKey(variant.attributeValueIds));
    setImageDraft(variant.imageUrl);
    setUploadError("");
  }

  async function handleVariantUpload(file?: File) {
    if (!file) return;
    setUploadError("");
    if (file.size > 5 * 1024 * 1024) { setUploadError("Images must be 5 MB or smaller."); return; }
    setUploading(true);
    try { setImageDraft(await uploadImage(file)); }
    catch (error) { setUploadError(error instanceof Error ? error.message : "Image upload failed."); }
    finally { setUploading(false); }
  }

  function saveDrawer() {
    if (!drawer?.id || !drawer.version) return;
    setDrawerMessage("");
    startDrawerTransition(async () => {
      const result = await updateVariantAction({
        variantId: drawer.id, version: drawer.version, sku: drawer.sku,
        sellingPrice: drawer.sellingPrice, discountPrice: drawer.discountPrice,
        status: drawer.status, imageUrl: drawer.imageUrl,
        ...(canViewCosts ? { costMode: drawer.costMode, currentCost: drawer.currentCost } : {}),
        reason: "Variant details edited from the product drawer",
      });
      setDrawerMessage(result.message);
      if (result.ok) { setDrawer(null); router.refresh(); }
    });
  }

  return <div className="space-y-4">
    <div className="rounded-xl border border-[#e8ede9] bg-[#fbfdfb] p-4">
      <div className="flex items-start justify-between gap-4"><div><h3 className="text-[12px] font-bold text-[#2b4034]">Choose attributes &amp; values</h3><p className="mt-1 text-[10px] leading-5 text-slate-500">Generated variants are the Cartesian product of the selected values. SKU codes are appended to the base SKU and can be edited.</p></div><span className="rounded-full bg-white px-2.5 py-1 text-[10px] font-semibold text-slate-500">Max 500 variants</span></div>
      {attributes.length ? <div className="mt-4 flex flex-wrap gap-2">{attributes.map((attribute) => {
        const selected = activeAttributeIds.includes(attribute.id);
        return <label key={attribute.id} className={`inline-flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-2 text-[11px] font-semibold ${selected ? "border-[#b8d2bf] bg-[#edf6ef] text-[#315a40]" : "border-slate-200 bg-white text-slate-600"}`}><input type="checkbox" checked={selected} disabled={!canEdit || (!selected && attribute.status !== "ACTIVE")} onChange={(event) => changeAttributes(event.target.checked ? [...activeAttributeIds, attribute.id] : activeAttributeIds.filter((id) => id !== attribute.id))} />{attribute.name}{attribute.status !== "ACTIVE" ? <span className="text-[9px] text-amber-700">{attribute.status ?? "Inactive"}</span> : null}</label>;
      })}</div> : <div className="mt-3 rounded-lg bg-white px-3 py-2 text-[10px] text-slate-500">No active catalog attributes. Add them in Catalog settings to create variants.</div>}
      {activeAttributeIds.map((id) => {
        const attribute = attributes.find((item) => item.id === id);
        if (!attribute) return null;
        return <div key={id} className="mt-4 border-t border-slate-100 pt-3"><div className="text-[10px] font-bold uppercase tracking-wide text-slate-500">{attribute.name} values</div><div className="mt-2 flex flex-wrap gap-2">{attribute.values.map((value) => {
          const chosen = (selectedValues[id] ?? []).includes(value.id);
          return <label key={value.id} className={`inline-flex cursor-pointer items-center gap-2 rounded-lg border px-2.5 py-1.5 text-[10px] ${chosen ? "border-[#c7dacb] bg-white text-[#315a40]" : "border-transparent bg-white text-slate-500"}`}><input type="checkbox" checked={chosen} disabled={!canEdit || (!chosen && value.status !== "ACTIVE")} onChange={(event) => changeValues(id, value.id, event.target.checked)} />{value.value}{value.status !== "ACTIVE" ? <span className="text-[9px] text-amber-700">{value.status ?? "Inactive"}</span> : null}</label>;
        })}</div></div>;
      })}
    </div>

    {builderError ? <div className="banner banner-warning" role="status">{builderError}</div> : null}
    <div className="flex flex-wrap items-center justify-between gap-2"><div><h3 className="text-[12px] font-bold text-[#2b4034]">Variants &amp; pricing</h3><p className="mt-1 text-[10px] text-slate-500">{variants.length} generated · {variants.filter((variant) => variant.status === "ACTIVE").length} active</p></div>{mode === "edit" && canEdit ? <span className="text-[10px] text-slate-400">A saved variant can also be edited independently from its drawer.</span> : null}</div>

    {canEdit && variants.length ? <div className="rounded-xl border border-[#e8ede9] bg-white p-3">
      <div className="flex flex-wrap items-center gap-2"><span className="mr-auto text-[10px] font-semibold text-slate-500">{selectedKeys.length ? `${selectedKeys.length} variants selected` : "Bulk edit selected variants"}</span>
        <input className="field !min-h-[34px] !w-[120px]" aria-label="Bulk selling price" inputMode="decimal" placeholder="Set price" value={bulkSelling} onChange={(event) => setBulkSelling(event.target.value)} />
        <input className="field !min-h-[34px] !w-[120px]" aria-label="Bulk discount price" inputMode="decimal" placeholder="Set discount" value={bulkDiscount} onChange={(event) => setBulkDiscount(event.target.value)} />
        {canViewCosts ? <input className="field !min-h-[34px] !w-[120px]" aria-label="Bulk purchase cost" inputMode="decimal" placeholder="Set purchase cost" value={bulkCost} onChange={(event) => setBulkCost(event.target.value)} /> : null}
        <select className="select-field !min-h-[34px] !w-[120px]" aria-label="Bulk status" value={bulkStatus} onChange={(event) => setBulkStatus(event.target.value as "ACTIVE" | "INACTIVE")}><option value="ACTIVE">Active</option><option value="INACTIVE">Inactive</option></select>
        <button className="button button-secondary !min-h-[34px] !px-3" type="button" disabled={!selectedKeys.length} onClick={applyBulk}><Check size={13} />Apply</button>
        <button className="button button-secondary !min-h-[34px] !px-3" type="button" disabled={!selectedKeys.length} onClick={resetInherited}><RotateCcw size={13} />Reset inherited</button>
        <button className="button button-danger !min-h-[34px] !px-3" type="button" disabled={!selectedKeys.length || variants.length - selectedKeys.length < 1} onClick={removeSelected}><Trash2 size={13} />Remove</button>
      </div>
      {canViewCosts ? <div className="mt-2 max-w-lg"><label className="field-label" htmlFor="bulk-cost-reason">Cost change reason</label><input id="bulk-cost-reason" className="field !min-h-[34px]" maxLength={500} placeholder="Reason saved to the cost history" onChange={(event) => onCostReasonChange(event.target.value)} /></div> : null}
    </div> : null}

    <div className="overflow-x-auto rounded-xl border border-[#e8ede9] bg-white">
      {variants.length ? <table className="data-table min-w-[1040px]"><thead><tr><th><input type="checkbox" aria-label="Select all variants" disabled={!canEdit} checked={variants.length > 0 && variants.every((variant) => selectedKeys.includes(combinationKey(variant.attributeValueIds)))} onChange={(event) => setSelectedKeys(event.target.checked ? variants.map((variant) => combinationKey(variant.attributeValueIds)) : [])} /></th><th>SKU / attributes</th><th>Selling price</th><th>Discount</th>{canViewCosts ? <th>Purchase cost</th> : null}<th>Status</th><th>Image</th><th>Details</th></tr></thead><tbody>{variants.map((variant) => {
        const key = combinationKey(variant.attributeValueIds);
        const check = skuChecks[key];
        const detail = variant.id ? variantDetails.find((item) => item.id === variant.id) : undefined;
        return <tr key={key}>
          <td><input type="checkbox" aria-label={`Select ${variant.label}`} disabled={!canEdit} checked={selectedKeys.includes(key)} onChange={(event) => setSelectedKeys((current) => event.target.checked ? [...new Set([...current, key])] : current.filter((selected) => selected !== key))} /></td>
          <td><div className="min-w-[245px]"><div className="flex items-center gap-2"><input className="field !min-h-[34px] !w-[160px] font-mono uppercase" aria-label={`${variant.label} SKU`} value={variant.sku} maxLength={30} disabled={!canEdit || attributeIds.length === 0} onBlur={() => checkRowSku(key, variant.sku)} onChange={(event) => updateVariant(key, (current) => ({ ...current, sku: event.target.value.toUpperCase(), skuManual: true }))} />{check ? <span className={`text-[9px] ${check === "available" ? "text-emerald-700" : check === "taken" ? "text-rose-600" : "text-slate-400"}`}>{check === "checking" ? "Checking…" : check === "available" ? "Available" : check === "taken" ? "Already used" : "Check failed"}</span> : null}</div><div className="mt-1 text-[10px] text-slate-400">{variant.attributeValueIds.length ? displayAttributes(variant.attributeValueIds, attributes) : "Default variant"}</div></div></td>
          <td><input className="field !min-h-[34px] !w-[120px]" aria-label={`${variant.label} selling price override`} type="number" min="0.01" step="0.01" placeholder="Inherit base" value={variant.sellingPrice} disabled={!canEdit} onChange={(event) => updateVariant(key, (current) => ({ ...current, sellingPrice: event.target.value }))} /><div className="cell-secondary">Effective {variant.sellingPrice || baseSellingPrice ? formatBDT(variant.sellingPrice || baseSellingPrice) : "set base price"}</div></td>
          <td><input className="field !min-h-[34px] !w-[120px]" aria-label={`${variant.label} discount price override`} type="number" min="0" step="0.01" placeholder="Inherit base" value={variant.discountPrice} disabled={!canEdit} onChange={(event) => updateVariant(key, (current) => ({ ...current, discountPrice: event.target.value }))} /><div className="cell-secondary">Effective {variant.discountPrice || baseDiscountPrice ? formatBDT(variant.discountPrice || baseDiscountPrice) : "no discount"}</div></td>
          {canViewCosts ? <td><div className="flex items-center gap-1.5"><select className="select-field !min-h-[34px] !w-[105px]" aria-label={`${variant.label} cost inheritance`} value={variant.costMode} disabled={!canEdit} onChange={(event) => updateVariant(key, (current) => ({ ...current, costMode: event.target.value as "INHERIT" | "OVERRIDE", currentCost: event.target.value === "INHERIT" ? "" : current.currentCost }))}><option value="INHERIT">Inherit</option><option value="OVERRIDE">Override</option></select>{variant.costMode === "OVERRIDE" ? <input className="field !min-h-[34px] !w-[110px]" aria-label={`${variant.label} purchase cost`} type="number" min="0" step="0.01" placeholder="Optional" value={variant.currentCost} disabled={!canEdit} onChange={(event) => updateVariant(key, (current) => ({ ...current, currentCost: event.target.value }))} /> : null}</div></td> : null}
          <td><select className="select-field !min-h-[34px] !w-[110px]" aria-label={`${variant.label} status`} value={variant.status} disabled={!canEdit} onChange={(event) => updateVariant(key, (current) => ({ ...current, status: event.target.value as "ACTIVE" | "INACTIVE" }))}><option value="ACTIVE">Active</option><option value="INACTIVE">Inactive</option></select></td>
          <td><button className="button button-secondary !min-h-[34px] !px-2.5" disabled={!canEdit} onClick={() => void openImageEditor(variant)} type="button"><ImagePlus size={13} />{variant.imageUrl ? "Change" : "Add"}</button></td>
          <td>{mode === "edit" && variant.id ? <button className="button button-quiet !min-h-[34px] !px-2.5" disabled={!canOpenDrawer} title={!canOpenDrawer ? "Save or discard product changes before editing this variant independently." : "Edit variant independently"} onClick={() => { setDrawer({ ...variant }); setDrawerMessage(""); }} type="button"><Settings2 size={13} />Drawer</button> : detail ? <span className="text-[10px] text-slate-400">—</span> : null}</td>
        </tr>;
      })}</tbody></table> : <div className="p-8 text-center text-[11px] text-slate-500">Choose at least one value for each selected attribute to generate variant combinations.</div>}
    </div>

    {canViewCosts ? <p className="text-[10px] leading-5 text-slate-500">Purchase cost is optional and independent per variant. “Inherit” uses the product purchase cost; overrides are tracked in cost history.</p> : null}

    {imageTarget !== null ? <div className="fixed inset-0 z-[70] grid place-items-center bg-slate-950/45 p-4" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setImageTarget(null); }}><div className="w-full max-w-lg rounded-2xl bg-white p-5 shadow-2xl" role="dialog" aria-modal="true" aria-labelledby="variant-image-title"><div className="flex items-start justify-between gap-3"><div><h3 id="variant-image-title" className="text-[15px] font-bold text-[#22382c]">Variant image</h3><p className="mt-1 text-[11px] text-slate-500">Upload a JPG, PNG or WebP file up to 5 MB, or use a previewable HTTP(S) URL.</p></div><button className="icon-button !min-h-8 !min-w-8" onClick={() => setImageTarget(null)} type="button" aria-label="Close"><X size={15} /></button></div><div className="mt-4 grid min-h-32 place-items-center rounded-xl border border-dashed border-slate-200 bg-slate-50">{imageDraft ? <div className="h-32 w-full rounded-xl bg-contain bg-center bg-no-repeat" style={{ backgroundImage: `url(${JSON.stringify(imageDraft)})` }} /> : <span className="text-[11px] text-slate-400">No variant-specific image · base image will be used</span>}</div><div className="mt-4 space-y-3"><label className="block"><span className="field-label">Image URL</span><input className="field" type="url" value={imageDraft.startsWith("/uploads/") ? "" : imageDraft} onChange={(event) => setImageDraft(event.target.value)} placeholder="https://…" /></label><label className="button button-secondary cursor-pointer !min-h-[36px] !px-3"><ImagePlus size={14} />{uploading ? "Uploading…" : "Upload image"}<input className="sr-only" type="file" accept="image/jpeg,image/png,image/webp" disabled={uploading} onChange={(event) => void handleVariantUpload(event.target.files?.[0])} /></label>{uploadError ? <div className="banner banner-error">{uploadError}</div> : null}</div><div className="mt-5 flex justify-end gap-2"><button className="button button-quiet" onClick={() => setImageTarget(null)} type="button">Cancel</button><button className="button button-primary" onClick={() => { updateVariant(imageTarget, (current) => ({ ...current, imageUrl: imageDraft.trim() })); setImageTarget(null); }} type="button">Save image</button></div></div></div> : null}

    {drawer ? <div className="fixed inset-0 z-[75] flex justify-end bg-slate-950/40" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setDrawer(null); }}><aside className="flex h-full w-full max-w-xl flex-col overflow-y-auto bg-white shadow-2xl" role="dialog" aria-modal="true" aria-labelledby="variant-drawer-title"><div className="sticky top-0 z-10 flex items-center justify-between border-b border-slate-100 bg-white px-5 py-4"><div><h3 id="variant-drawer-title" className="text-[15px] font-bold text-[#24392e]">Variant details</h3><p className="mt-1 text-[10px] text-slate-400">Saved independently with a version check</p></div><button className="icon-button" type="button" aria-label="Close variant drawer" onClick={() => setDrawer(null)}><X size={16} /></button></div><div className="flex-1 space-y-5 p-5"><label className="block"><span className="field-label">SKU</span><input className="field font-mono uppercase" maxLength={30} value={drawer.sku} disabled={!drawer.attributeValueIds.length} onBlur={() => checkRowSku(combinationKey(drawer.attributeValueIds), drawer.sku)} onChange={(event) => setDrawer((current) => current ? { ...current, sku: event.target.value.toUpperCase() } : current)} /></label><div className="grid grid-cols-2 gap-3"><label><span className="field-label">Selling price override</span><input className="field" type="number" min="0.01" step="0.01" placeholder="Inherit product" value={drawer.sellingPrice} onChange={(event) => setDrawer((current) => current ? { ...current, sellingPrice: event.target.value } : current)} /></label><label><span className="field-label">Discount price override</span><input className="field" type="number" min="0" step="0.01" placeholder="Inherit product" value={drawer.discountPrice} onChange={(event) => setDrawer((current) => current ? { ...current, discountPrice: event.target.value } : current)} /></label></div>{canViewCosts ? <div className="rounded-xl border border-[#e8ede9] p-4"><div className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">Effective purchase cost</div><div className="mt-1 text-[16px] font-bold text-[#283c31]">{selectedVariantDetails?.effectiveCost ? formatBDT(selectedVariantDetails.effectiveCost) : "Not set"}</div><div className="mt-3 grid grid-cols-2 gap-3"><label><span className="field-label">Cost mode</span><select className="select-field" value={drawer.costMode} onChange={(event) => setDrawer((current) => current ? { ...current, costMode: event.target.value as "INHERIT" | "OVERRIDE", currentCost: event.target.value === "INHERIT" ? "" : current.currentCost } : current)}><option value="INHERIT">Inherit</option><option value="OVERRIDE">Override</option></select></label>{drawer.costMode === "OVERRIDE" ? <label><span className="field-label">Purchase cost</span><input className="field" type="number" min="0" step="0.01" value={drawer.currentCost} onChange={(event) => setDrawer((current) => current ? { ...current, currentCost: event.target.value } : current)} /></label> : null}</div></div> : null}<label className="block"><span className="field-label">Variant status</span><select className="select-field" value={drawer.status} onChange={(event) => setDrawer((current) => current ? { ...current, status: event.target.value as "ACTIVE" | "INACTIVE" } : current)}><option value="ACTIVE">Active</option><option value="INACTIVE">Inactive</option></select></label><label className="block"><span className="field-label">Variant image URL</span><input className="field" type="url" value={drawer.imageUrl} onChange={(event) => setDrawer((current) => current ? { ...current, imageUrl: event.target.value } : current)} placeholder="https://…" /></label>{canViewInventory ? <><div><div className="mb-2 text-[10px] font-bold uppercase tracking-wide text-slate-500">Stock by store</div>{selectedVariantDetails?.storeStock.length ? <div className="space-y-2">{selectedVariantDetails.storeStock.map((stock) => <div key={stock.storeId} className="flex items-center justify-between rounded-lg bg-slate-50 px-3 py-2 text-[10px]"><span className="font-semibold text-slate-600">{stock.storeName} <span className="font-normal text-slate-400">· {stock.storeCode}</span></span><span className="text-slate-500">On hand {stock.onHand} · Reserved {stock.reserved} · Available {stock.available}</span></div>)}</div> : <div className="rounded-lg bg-slate-50 px-3 py-2 text-[10px] text-slate-400">No stock balances recorded.</div>}</div><div className="flex items-center justify-between rounded-lg border border-slate-100 px-3 py-2"><span className="text-[10px] text-slate-500">Transaction history</span><span className="text-[10px] font-semibold text-slate-700">{selectedVariantDetails?.hasTransactionHistory ? "Present" : "None"}</span></div><div><a href={`/inventory/variants/${drawer.id}/movements`} className="text-link">Open movement history <span aria-hidden="true">→</span></a></div></> : null}{drawerMessage ? <div className={`banner ${drawerMessage.toLowerCase().includes("updated") ? "" : "banner-error"}`} role="status">{drawerMessage}</div> : null}</div><div className="sticky bottom-0 flex gap-2 border-t border-slate-100 bg-white p-4"><button className="button button-quiet flex-1" type="button" disabled={drawerBusy} onClick={() => setDrawer(null)}>Cancel</button><button className="button button-primary flex-1" type="button" disabled={drawerBusy} onClick={saveDrawer}>{drawerBusy ? <LoaderCircle size={15} className="animate-spin" /> : <Check size={15} />}Save variant</button></div></aside></div> : null}
  </div>;
}
