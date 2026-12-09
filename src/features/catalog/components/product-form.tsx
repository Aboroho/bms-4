"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { ArrowLeft, Check, ImagePlus, LoaderCircle, Plus, RotateCcw, Save, X } from "lucide-react";
import { createProductAction, updateProductAction, createCatalogBrandAction, setProductStatusAction } from "@/features/catalog/actions";
import { formatBDT } from "@/lib/money";
import { VariantBuilder, type AttributeOption, type VariantDetail, type VariantDraft } from "@/features/catalog/components/variant-builder";
import { generatedVariantSku } from "@/features/catalog/sku";

type CategoryOption = { id: string; name: string; parentId: string | null; path: string[]; label: string; status?: string };
type BrandOption = { id: string; name: string; status?: string };
type ImageDraft = { url: string; alt: string };
type ProductValues = {
  title: string; slug: string; baseSku: string; categoryId: string; brandId: string; description: string;
  sellingPrice: string; discountPrice: string; currentCost: string; primaryImageUrl: string; status: "ACTIVE" | "INACTIVE";
  seoTitle: string; seoDescription: string; attributeIds: string[]; selectedValues: Record<string, string[]>; variants: VariantDraft[];
  images: ImageDraft[]; version?: number; costReason: string;
};
type ActivityItem = { id: string; action: string; reason: string | null; occurredAt: Date | string; actorLabel: string };
type StockVariant = { id: string; sku: string; label: string; storeStock: VariantDetail["storeStock"]; hasTransactionHistory?: boolean; retired?: boolean; effectiveCost?: string | null; costEvents?: VariantDetail["costEvents"] };
type DetailData = { activity?: ActivityItem[]; variants?: StockVariant[]; canViewInventory?: boolean };
type VariantReview = { kept: string[]; added: string[]; removed: string[]; deactivated: string[] };
type ProductInitial = Omit<Partial<ProductValues>, "variants" | "images" | "attributeIds"> & {
  status?: "ACTIVE" | "INACTIVE" | "ARCHIVED";
  attributeIds?: string[];
  variants?: (Partial<VariantDraft> & { id?: string; version?: number; sku: string; attributeValueIds?: string[]; status?: "ACTIVE" | "INACTIVE" })[];
  images?: ImageDraft[];
};
type Props = {
  mode: "create" | "edit";
  productId?: string;
  initial?: ProductInitial;
  categories: CategoryOption[];
  brands: BrandOption[];
  attributes: AttributeOption[];
  canViewCosts: boolean;
  canViewProducts?: boolean;
  canManageCatalog?: boolean;
  canRestore?: boolean;
  readOnly?: boolean;
  archived?: boolean;
  detail?: DetailData;
  initialNotice?: string;
};

function slugify(value: string) {
  return value.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 180);
}

function combinationKey(ids: readonly string[]) { return [...ids].sort().join("|"); }

function deriveSelectedValues(attributeIds: string[], variants: VariantDraft[], attributes: AttributeOption[]) {
  const ownerByValue = new Map(attributes.flatMap((attribute) => attribute.values.map((value) => [value.id, attribute.id] as const)));
  return Object.fromEntries(attributeIds.map((attributeId) => [
    attributeId,
    [...new Set(variants.flatMap((variant) => variant.attributeValueIds).filter((valueId) => ownerByValue.get(valueId) === attributeId))],
  ])) as Record<string, string[]>;
}

function makeValues(initial: ProductInitial | undefined, mode: "create" | "edit", attributes: AttributeOption[]): ProductValues {
  const baseSku = initial?.baseSku ?? "";
  const attributeIds = initial?.attributeIds ?? [];
  const variants: VariantDraft[] = initial?.variants?.length
    ? initial.variants.map((variant) => {
      const attributeValueIds = variant.attributeValueIds ?? [];
      const sku = attributeValueIds.length ? variant.sku : generatedVariantSku(baseSku, [], attributes);
      return {
        id: variant.id, version: variant.version, sku,
        skuManual: attributeValueIds.length > 0 && variant.sku.toUpperCase() !== generatedVariantSku(baseSku, attributeValueIds, attributes).toUpperCase(),
        label: attributeValueIds.length ? variant.label ?? "Default" : "Default",
        attributeValueIds, sellingPrice: variant.sellingPrice ?? "", discountPrice: variant.discountPrice ?? "",
        costMode: variant.costMode ?? "INHERIT", currentCost: variant.currentCost ?? "", imageUrl: variant.imageUrl ?? "",
        status: variant.status ?? "ACTIVE",
      };
    })
    : [{ sku: generatedVariantSku(baseSku, [], attributes), skuManual: false, label: "Default", attributeValueIds: [], sellingPrice: "", discountPrice: "", costMode: "INHERIT", currentCost: "", imageUrl: "", status: "ACTIVE" }];
  return {
    title: initial?.title ?? "", slug: initial?.slug ?? "", baseSku, categoryId: initial?.categoryId ?? "", brandId: initial?.brandId ?? "",
    description: initial?.description ?? "", sellingPrice: initial?.sellingPrice ?? "", discountPrice: initial?.discountPrice ?? "", currentCost: initial?.currentCost ?? "",
    primaryImageUrl: initial?.primaryImageUrl ?? "", status: initial?.status === "INACTIVE" ? "INACTIVE" : "ACTIVE",
    seoTitle: initial?.seoTitle ?? "", seoDescription: initial?.seoDescription ?? "", attributeIds, selectedValues: deriveSelectedValues(attributeIds, variants, attributes),
    variants, images: initial?.images?.map((image) => ({ url: image.url, alt: image.alt ?? "" })) ?? [], version: initial?.version,
    costReason: "",
  };
}

function reviewVariantChanges(initial: ProductInitial | undefined, current: ProductValues, attributes: AttributeOption[], detail?: DetailData): VariantReview | null {
  const previous = makeValues(initial, "edit", attributes);
  const previousIds = [...previous.attributeIds].sort();
  const nextIds = [...current.attributeIds].sort();
  const attributeChanged = JSON.stringify(previousIds) !== JSON.stringify(nextIds);
  const oldByKey = new Map(previous.variants.map((variant) => [combinationKey(variant.attributeValueIds), variant]));
  const newByKey = new Map(current.variants.map((variant) => [combinationKey(variant.attributeValueIds), variant]));
  const oldKeys = [...oldByKey.keys()].sort();
  const newKeys = [...newByKey.keys()].sort();
  if (!attributeChanged && JSON.stringify(oldKeys) === JSON.stringify(newKeys)) return null;
  const kept: string[] = [];
  const added = current.variants.filter((variant) => !oldByKey.has(combinationKey(variant.attributeValueIds))).map((variant) => `${variant.label} (${variant.sku})`);
  const deactivated: string[] = [];
  const removed: string[] = [];
  for (const variant of previous.variants) {
    const key = combinationKey(variant.attributeValueIds);
    const next = newByKey.get(key);
    const label = `${variant.label} (${variant.sku})`;
    const hasHistory = Boolean(variant.id && detail?.variants?.find((item) => item.id === variant.id)?.hasTransactionHistory);
    if (!next) (hasHistory ? deactivated : removed).push(label);
    else if (hasHistory && next.status === "INACTIVE" && variant.status !== "INACTIVE") deactivated.push(label);
    else kept.push(`${next.label} (${next.sku})`);
  }
  return { kept, added, removed, deactivated };
}

function isSupportedImage(file: File) {
  return ["image/jpeg", "image/png", "image/webp"].includes(file.type) && file.size > 0 && file.size <= 5 * 1024 * 1024;
}

async function uploadImage(file: File) {
  if (!isSupportedImage(file)) throw new Error("Upload a JPG, PNG or WebP image up to 5 MB.");
  const form = new FormData();
  form.set("file", file);
  const response = await fetch("/api/catalog/images", { method: "POST", body: form });
  const payload = await response.json() as { url?: string; message?: string };
  if (!response.ok || !payload.url) throw new Error(payload.message ?? "Image upload failed.");
  return payload.url;
}

async function checkAvailability(type: "slug" | "sku", value: string, productId?: string) {
  const params = new URLSearchParams({ type, value });
  if (productId) params.set("productId", productId);
  const response = await fetch(`/api/catalog/check?${params.toString()}`, { cache: "no-store" });
  const data = await response.json() as { available?: boolean; message?: string };
  if (!response.ok) throw new Error(data.message ?? `Could not check ${type}.`);
  return Boolean(data.available);
}

async function checkSkuAvailability(values: string[], productId?: string) {
  const response = await fetch("/api/catalog/check", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ type: "sku", values, ...(productId ? { productId } : {}) }), cache: "no-store",
  });
  const data = await response.json() as { availability?: Record<string, boolean>; message?: string };
  if (!response.ok || !data.availability) throw new Error(data.message ?? "Could not check SKUs.");
  return data.availability;
}

function imageBackground(url: string | null | undefined) {
  return url ? { backgroundImage: `url(${JSON.stringify(url)})`, backgroundSize: "contain", backgroundRepeat: "no-repeat", backgroundPosition: "center" } : undefined;
}

function formatActivityDate(date: Date | string) {
  const value = new Date(date);
  return Number.isNaN(value.getTime()) ? "" : new Intl.DateTimeFormat("en-BD", { dateStyle: "medium", timeStyle: "short" }).format(value);
}

export function ProductForm({ mode, productId, initial, categories, brands, attributes, canViewCosts, canViewProducts = true, canManageCatalog = false, canRestore = false, readOnly = false, archived = false, detail, initialNotice }: Props) {
  const router = useRouter();
  const [values, setValues] = useState<ProductValues>(() => makeValues(initial, mode, attributes));
  const [selectedValues, setSelectedValues] = useState<Record<string, string[]>>(() => makeValues(initial, mode, attributes).selectedValues);
  const baselineRef = useRef(values);
  const initialVersion = useRef(initial?.version);
  const [autoSlug, setAutoSlug] = useState(mode === "create");
  const [activePanel, setActivePanel] = useState("details");
  const [review, setReview] = useState<VariantReview | null>(null);
  const [pendingIntent, setPendingIntent] = useState("save");
  const [message, setMessage] = useState(initialNotice ?? "");
  const [fieldChecks, setFieldChecks] = useState<Record<string, "checking" | "available" | "taken" | "error">>({});
  const [savingCheck, setSavingCheck] = useState(false);
  const [uploadingPrimary, setUploadingPrimary] = useState(false);
  const [uploadingGallery, setUploadingGallery] = useState(false);
  const [uploadMessage, setUploadMessage] = useState("");
  const [galleryUrl, setGalleryUrl] = useState("");
  const [brandModal, setBrandModal] = useState(false);
  const [brandName, setBrandName] = useState("");
  const [brandMessage, setBrandMessage] = useState("");
  const [brandBusy, setBrandBusy] = useState(false);
  const [busy, startTransition] = useTransition();
  const isDirty = JSON.stringify(values) !== JSON.stringify(baselineRef.current);
  const isLocked = readOnly || archived;
  const hasLegacyDefaultMismatch = mode === "edit" && Boolean(initial?.variants?.some((variant) => {
    const hasAttributes = Boolean(variant.attributeValueIds?.length);
    return !hasAttributes && (variant.sku.toUpperCase() !== (initial.baseSku ?? "").toUpperCase() || (variant.label ?? "Default").toLowerCase() !== "default");
  }));

  useEffect(() => {
    if (initialVersion.current === initial?.version) return;
    initialVersion.current = initial?.version;
    const next = makeValues(initial, mode, attributes);
    setValues(next);
    setSelectedValues(next.selectedValues);
    baselineRef.current = next;
  }, [initial?.version, initial, mode, attributes]);

  useEffect(() => {
    if (!isDirty || isLocked) return;
    const handler = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; };
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, [isDirty, isLocked]);

  function update<K extends keyof ProductValues>(key: K, value: ProductValues[K]) {
    setValues((current) => ({ ...current, [key]: value }));
  }

  function updateBaseSku(value: string) {
    const baseSku = value.toUpperCase().replace(/[^A-Z0-9-]/g, "");
    setValues((current) => ({
      ...current,
      baseSku,
      ...(autoSlug && !slugify(current.title) ? { slug: slugify(baseSku) } : {}),
      variants: current.variants.map((variant) => variant.skuManual ? variant : { ...variant, sku: generatedVariantSku(baseSku, variant.attributeValueIds, attributes) }),
    }));
  }

  function updateTitle(value: string) {
    setValues((current) => ({ ...current, title: value, ...(autoSlug ? { slug: slugify(value) || slugify(current.baseSku) } : {}) }));
  }

  async function checkField(key: string, type: "slug" | "sku", value: string) {
    const cleaned = type === "sku" ? value.trim().toUpperCase() : value.trim().toLowerCase();
    if (!cleaned) return;
    setFieldChecks((current) => ({ ...current, [key]: "checking" }));
    try {
      const available = await checkAvailability(type, cleaned, productId);
      setFieldChecks((current) => ({ ...current, [key]: available ? "available" : "taken" }));
    } catch {
      setFieldChecks((current) => ({ ...current, [key]: "error" }));
    }
  }

  async function validateUniqueFields() {
    setSavingCheck(true);
    setMessage("");
    try {
      const slug = values.slug || slugify(values.title) || slugify(values.baseSku);
      const slugs = new Set<string>();
      const skuSet = new Set<string>();
      const skus = [values.baseSku, ...values.variants.map((variant) => variant.sku)].map((sku) => sku.trim().toUpperCase()).filter(Boolean);
      const isDefaultShare = values.attributeIds.length === 0 && values.variants.length === 1 && values.variants[0]?.label.toLowerCase() === "default" && skus[0] === skus[1];
      for (const sku of skus) {
        if (skuSet.has(sku) && !(isDefaultShare && sku === values.baseSku.toUpperCase())) {
          throw new Error(`SKU ${sku} is duplicated in this product.`);
        }
        skuSet.add(sku);
      }
      if (!slug) throw new Error("Product title must produce a valid slug.");
      if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) throw new Error("Use lowercase letters, numbers and hyphens for the slug.");
      slugs.add(slug);
      const skuValues = [...skuSet];
      const [slugAvailable, skuAvailability] = await Promise.all([
        checkAvailability("slug", slug, productId),
        checkSkuAvailability(skuValues, productId),
      ]);
      if (!slugAvailable) throw new Error("That product slug is already in use.");
      const duplicateSku = skuValues.find((sku) => skuAvailability[sku] !== true);
      if (duplicateSku) throw new Error(`SKU ${duplicateSku} is already used by another product or variant.`);
      return { ok: true as const, slug };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : "Check the product slug and SKUs.";
      setMessage(errorMessage);
      return { ok: false as const };
    } finally {
      setSavingCheck(false);
    }
  }

  async function handleUploadPrimary(file?: File) {
    if (!file) return;
    setUploadMessage("");
    setUploadingPrimary(true);
    try { update("primaryImageUrl", await uploadImage(file)); }
    catch (error) { setUploadMessage(error instanceof Error ? error.message : "Image upload failed."); }
    finally { setUploadingPrimary(false); }
  }

  async function handleUploadGallery(files: FileList | null) {
    if (!files?.length) return;
    const chosen = [...files];
    if (values.images.length + chosen.length > 12) { setUploadMessage("A product can have up to 12 gallery images."); return; }
    setUploadMessage("");
    setUploadingGallery(true);
    try {
      const urls = await Promise.all(chosen.map((file) => uploadImage(file)));
      setValues((current) => ({ ...current, images: [...current.images, ...urls.map((url) => ({ url, alt: "" }))] }));
    } catch (error) { setUploadMessage(error instanceof Error ? error.message : "Gallery upload failed."); }
    finally { setUploadingGallery(false); }
  }

  function addGalleryUrl() {
    const value = galleryUrl.trim();
    try {
      const url = new URL(value);
      if (!(["http:", "https:"].includes(url.protocol) && url.hostname)) throw new Error();
    } catch {
      setUploadMessage("Enter a valid previewable HTTP(S) image URL.");
      return;
    }
    if (values.images.length >= 12) { setUploadMessage("A product can have up to 12 gallery images."); return; }
    setValues((current) => ({ ...current, images: [...current.images, { url: value, alt: "" }] }));
    setGalleryUrl("");
    setUploadMessage("");
  }

  function cancel() {
    if (isDirty && !window.confirm("Discard your unsaved product changes?")) return;
    router.push("/products");
  }

  function discard() {
    if (!isDirty || window.confirm("Discard all unsaved changes?")) {
      const next = JSON.parse(JSON.stringify(baselineRef.current)) as ProductValues;
      setValues(next);
      setSelectedValues(next.selectedValues);
      setMessage("");
    }
  }

  async function performSave(intent: string) {
    const uniqueness = await validateUniqueFields();
    if (!uniqueness.ok) return;
    const payload = {
      title: values.title, slug: uniqueness.slug, baseSku: values.baseSku, categoryId: values.categoryId, brandId: values.brandId,
      description: values.description, sellingPrice: values.sellingPrice, discountPrice: values.discountPrice, currentCost: values.currentCost,
      primaryImageUrl: values.primaryImageUrl, images: values.images, seoTitle: values.seoTitle, seoDescription: values.seoDescription,
      attributeIds: values.attributeIds, variants: values.variants, status: values.status, version: values.version, costReason: values.costReason,
    };
    startTransition(async () => {
      const result = mode === "create" ? await createProductAction(payload) : await updateProductAction(productId ?? "", payload);
      setMessage(result.message);
      if (!result.ok) return;
      if (mode === "create") {
        const id = "id" in result ? result.id : undefined;
        if (intent === "another" || !canViewProducts) { router.push(`/products/new?created=${Date.now()}`); router.refresh(); }
        else if (id) { router.push(`/products/${id}?created=1`); router.refresh(); }
      } else if (productId) {
        router.push(`/products/${productId}?updated=1`);
        router.refresh();
      }
    });
  }

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (isLocked) return;
    const missingAttribute = values.attributeIds.find((attributeId) => !(selectedValues[attributeId]?.length));
    if (missingAttribute) { setMessage("Select at least one value for every selected attribute."); setActivePanel("variants"); return; }
    const submitter = (event.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null;
    const intent = submitter?.dataset.intent ?? "save";
    if (mode === "edit") {
      const changes = reviewVariantChanges(initial, values, attributes, detail);
      if (changes) { setPendingIntent(intent); setReview(changes); return; }
    }
    void performSave(intent);
  }

  function confirmReviewAndSave() {
    const intent = pendingIntent;
    setReview(null);
    void performSave(intent);
  }

  async function addBrand() {
    const name = brandName.trim();
    if (!name) { setBrandMessage("Brand name is required."); return; }
    setBrandBusy(true);
    setBrandMessage("");
    const result = await createCatalogBrandAction(name);
    setBrandBusy(false);
    setBrandMessage(result.message);
    if (result.ok && "id" in result && result.id) {
      setValues((current) => ({ ...current, brandId: result.id as string }));
      setBrandModal(false);
      setBrandName("");
      router.refresh();
    }
  }

  async function restoreArchived() {
    if (!productId || !window.confirm("Restore this archived product as Inactive?")) return;
    startTransition(async () => {
      const result = await setProductStatusAction(productId, "INACTIVE");
      setMessage(result.message);
      if (result.ok) {
        router.push(`/products/${productId}?restored=1`);
        router.refresh();
      }
    });
  }

  const sections = [
    { id: "basic", label: "Basic Information" },
    { id: "pricing", label: "Pricing" },
    { id: "variants", label: "Attributes & Variants" },
    { id: "images", label: "Images" },
    { id: "metadata", label: "Metadata" },
  ];
  const editTabs = [
    { id: "details", label: "Details" }, { id: "variants", label: "Variants" }, { id: "images", label: "Images" }, { id: "stock", label: "Stock" }, { id: "history", label: "History" },
  ];

  const costReasonField = canViewCosts ? <div className="mt-4"><label className="field-label" htmlFor="costReason">Purchase cost change reason</label><input id="costReason" className="field" maxLength={500} value={values.costReason} onChange={(event) => update("costReason", event.target.value)} placeholder="Optional for a new product" /></div> : null;
  const basicSection = <section id="basic" className="card form-section scroll-mt-24">
    <h2 className="form-section-title">Basic Information</h2><p className="form-section-desc">Set a unique identity and choose an active category for the catalog tree.</p>
    <div className="form-grid">
      <div><label className="field-label" htmlFor="title">Product title <span className="text-rose-500">*</span></label><input id="title" className="field" value={values.title} onChange={(event) => updateTitle(event.target.value)} maxLength={150} required disabled={isLocked} placeholder="e.g. Everyday leather tote" /><div className="field-hint">{values.title.length}/150 characters</div></div>
      <div><label className="field-label" htmlFor="slug">Slug <span className="text-rose-500">*</span></label><div className="flex gap-2"><input id="slug" className="field min-w-0" value={values.slug} onChange={(event) => { setAutoSlug(false); update("slug", event.target.value.toLowerCase().replace(/[^a-z0-9-]/g, "-")); }} onBlur={() => void checkField("slug", "slug", values.slug)} maxLength={180} required disabled={isLocked} placeholder="product-slug" />{mode === "create" && !isLocked ? <button className="button button-secondary !min-h-[42px] !px-3" type="button" title="Resume auto slug from title" onClick={() => { setAutoSlug(true); update("slug", slugify(values.title)); }}><RotateCcw size={14} /></button> : null}</div><div className="field-hint">Lowercase letters, numbers and hyphens only. {fieldChecks.slug === "checking" ? "Checking…" : fieldChecks.slug === "available" ? "Available" : fieldChecks.slug === "taken" ? "Already in use" : fieldChecks.slug === "error" ? "Could not check" : ""}</div></div>
      <div><label className="field-label" htmlFor="baseSku">Base SKU <span className="text-rose-500">*</span></label><input id="baseSku" className="field font-mono uppercase" value={values.baseSku} onChange={(event) => updateBaseSku(event.target.value)} onBlur={() => void checkField("baseSku", "sku", values.baseSku)} maxLength={30} pattern="[A-Za-z0-9-]+" required disabled={isLocked} placeholder="BAG-014" /><div className="field-hint">Uppercase letters, numbers and hyphens · {values.baseSku.length}/30{fieldChecks.baseSku === "checking" ? " · Checking…" : fieldChecks.baseSku === "available" ? " · Available" : fieldChecks.baseSku === "taken" ? " · Already in use" : fieldChecks.baseSku === "error" ? " · Could not check" : ""}</div></div>
      <div><label className="field-label" htmlFor="status">Product status</label><select id="status" className="select-field" value={values.status} onChange={(event) => update("status", event.target.value as ProductValues["status"])} disabled={isLocked}><option value="ACTIVE">Active</option><option value="INACTIVE">Inactive</option></select><div className="field-hint">Inactive products are hidden from sales and purchasing pickers; active variants remain available for stock adjustments.</div></div>
      <div><label className="field-label" htmlFor="category">Category <span className="text-rose-500">*</span></label><select id="category" className="select-field" value={values.categoryId} onChange={(event) => update("categoryId", event.target.value)} required disabled={isLocked}><option value="">Choose an active category</option>{categories.map((category) => <option key={category.id} value={category.id} disabled={category.status !== "ACTIVE" && category.id !== values.categoryId}>{category.label}{category.status !== "ACTIVE" ? ` · ${category.status?.toLowerCase() ?? "inactive"}` : ""}</option>)}</select></div>
      <div><div className="flex items-center justify-between"><label className="field-label" htmlFor="brand">Brand</label>{canManageCatalog && !isLocked ? <button className="text-link" type="button" onClick={() => { setBrandModal(true); setBrandMessage(""); }}>Add brand</button> : null}</div><select id="brand" className="select-field" value={values.brandId} onChange={(event) => update("brandId", event.target.value)} disabled={isLocked}><option value="">No brand</option>{brands.map((brand) => <option key={brand.id} value={brand.id} disabled={brand.status !== "ACTIVE" && brand.id !== values.brandId}>{brand.name}{brand.status !== "ACTIVE" ? ` · ${brand.status?.toLowerCase() ?? "inactive"}` : ""}</option>)}</select></div>
      <div className="col-span-full"><label className="field-label" htmlFor="description">Description</label><textarea id="description" className="textarea-field min-h-[100px] py-3" value={values.description} onChange={(event) => update("description", event.target.value)} maxLength={5000} disabled={isLocked} placeholder="Product details for your team…" /><div className="field-hint text-right">{values.description.length}/5000 characters</div></div>
    </div>
  </section>;

  const pricingSection = <section id="pricing" className="card form-section scroll-mt-24">
    <h2 className="form-section-title">Pricing</h2><p className="form-section-desc">Base prices are inherited by variants unless an override is set.</p>
    <div className="form-grid">
      <div><label className="field-label" htmlFor="sellingPrice">Selling price (BDT) <span className="text-rose-500">*</span></label><input id="sellingPrice" className="field" type="number" inputMode="decimal" min="0.01" step="0.01" value={values.sellingPrice} onChange={(event) => update("sellingPrice", event.target.value)} required disabled={isLocked} /></div>
      <div><label className="field-label" htmlFor="discountPrice">Discount price (BDT)</label><input id="discountPrice" className="field" type="number" inputMode="decimal" min="0" step="0.01" value={values.discountPrice} onChange={(event) => update("discountPrice", event.target.value)} disabled={isLocked} /><div className="field-hint">Must be less than the effective selling price.</div></div>
      {canViewCosts ? <div><label className="field-label" htmlFor="currentCost">Purchase cost (BDT)</label><input id="currentCost" className="field" type="number" inputMode="decimal" min="0" step="0.01" value={values.currentCost} onChange={(event) => update("currentCost", event.target.value)} disabled={isLocked} /><div className="field-hint">Optional, non-negative and maintained manually.</div></div> : null}
    </div>
    {costReasonField}
  </section>;

  const variantSection = <section id="variants" className="card form-section scroll-mt-24">
    <h2 className="form-section-title">Attributes &amp; Variants</h2><p className="form-section-desc">Generate combinations, keep inherited pricing or add per-variant overrides.</p>
    {hasLegacyDefaultMismatch ? <div className="banner banner-warning">This legacy Default variant will be aligned to the product base SKU on save.</div> : null}
    <VariantBuilder
      attributes={attributes}
      variants={values.variants}
      attributeIds={values.attributeIds}
      selectedValues={selectedValues}
      baseSku={values.baseSku}
      baseSellingPrice={values.sellingPrice}
      baseDiscountPrice={values.discountPrice}
      mode={mode}
      productId={productId}
      canViewCosts={canViewCosts}
      canViewInventory={detail?.canViewInventory ?? false}
      canEdit={!isLocked}
      canOpenDrawer={!isLocked && !isDirty}
      variantDetails={detail?.variants as VariantDetail[] | undefined}
      onVariantsChange={(variants) => update("variants", variants)}
      onAttributeIdsChange={(attributeIds) => update("attributeIds", attributeIds)}
      onSelectedValuesChange={(selections) => { setSelectedValues(selections); update("selectedValues", selections); }}
      onCostReasonChange={(reason) => update("costReason", reason)}
    />
  </section>;

  const imagesSection = <section id="images" className="card form-section scroll-mt-24">
    <h2 className="form-section-title">Images</h2><p className="form-section-desc">Upload a product image or use a validated previewable HTTP(S) URL. The first image fallback is used when a variant has no image.</p>
    <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_190px]">
      <div className="space-y-4">
        <div><label className="field-label" htmlFor="primaryImageUrl">Primary image URL</label><div className="flex flex-col gap-2 sm:flex-row"><input id="primaryImageUrl" className="field min-w-0" type="text" inputMode="url" value={values.primaryImageUrl} onChange={(event) => update("primaryImageUrl", event.target.value)} disabled={isLocked} placeholder="https://…" /><label className={`button button-secondary cursor-pointer !min-h-[42px] ${isLocked ? "pointer-events-none opacity-50" : ""}`}><ImagePlus size={15} />{uploadingPrimary ? "Uploading…" : "Upload image"}<input className="sr-only" type="file" accept="image/jpeg,image/png,image/webp" disabled={isLocked || uploadingPrimary} onChange={(event) => void handleUploadPrimary(event.target.files?.[0])} /></label></div><div className="field-hint">JPG, PNG or WebP · up to 5 MB</div></div>
        <div><label className="field-label" htmlFor="galleryUrl">Gallery</label><div className="flex gap-2"><input id="galleryUrl" className="field min-w-0" type="url" value={galleryUrl} onChange={(event) => setGalleryUrl(event.target.value)} disabled={isLocked} placeholder="Add an image URL…" /><button className="button button-secondary !min-h-[42px]" type="button" disabled={isLocked || values.images.length >= 12} onClick={addGalleryUrl}><Plus size={14} />Add URL</button></div><div className="mt-2 flex flex-wrap items-center gap-2"><label className={`button button-quiet !min-h-[34px] !px-3 ${isLocked ? "pointer-events-none opacity-50" : ""}`}><ImagePlus size={14} />{uploadingGallery ? "Uploading…" : "Upload gallery images"}<input className="sr-only" type="file" accept="image/jpeg,image/png,image/webp" multiple disabled={isLocked || uploadingGallery || values.images.length >= 12} onChange={(event) => void handleUploadGallery(event.target.files)} /></label><span className="text-[10px] text-slate-400">{values.images.length}/12 images · use arrows to reorder</span></div></div>
      </div>
      <div className="grid h-40 place-items-center overflow-hidden rounded-xl border border-dashed border-slate-200 bg-slate-50"><div className="h-full w-full" style={imageBackground(values.primaryImageUrl)}>{!values.primaryImageUrl ? <div className="grid h-full place-items-center text-slate-400"><ImagePlus size={22} /></div> : null}</div></div>
    </div>
    {uploadMessage ? <div className="banner banner-error mt-3" role="status">{uploadMessage}</div> : null}
    {values.images.length ? <div className="mt-5 grid gap-3 sm:grid-cols-2 xl:grid-cols-3">{values.images.map((image, index) => <div key={`${image.url}-${index}`} className="flex gap-3 rounded-xl border border-slate-100 p-3"><div className="h-16 w-16 shrink-0 rounded-lg bg-slate-50" style={imageBackground(image.url)} /><div className="min-w-0 flex-1"><input className="field !min-h-[34px]" aria-label={`Gallery image ${index + 1} alt text`} maxLength={255} value={image.alt} disabled={isLocked} onChange={(event) => setValues((current) => ({ ...current, images: current.images.map((item, at) => at === index ? { ...item, alt: event.target.value } : item) }))} placeholder="Alt text" /><div className="mt-2 flex gap-1"><button className="button button-secondary !min-h-[28px] !px-2" type="button" disabled={isLocked || index === 0} title="Move up" onClick={() => setValues((current) => { const next = [...current.images]; [next[index - 1], next[index]] = [next[index]!, next[index - 1]!]; return { ...current, images: next }; })}>↑</button><button className="button button-secondary !min-h-[28px] !px-2" type="button" disabled={isLocked || index === values.images.length - 1} title="Move down" onClick={() => setValues((current) => { const next = [...current.images]; [next[index], next[index + 1]] = [next[index + 1]!, next[index]!]; return { ...current, images: next }; })}>↓</button><button className="button button-danger !min-h-[28px] !px-2" type="button" disabled={isLocked} onClick={() => setValues((current) => ({ ...current, images: current.images.filter((_, at) => at !== index) }))}><X size={12} />Remove</button></div></div></div>)}</div> : <div className="mt-4 rounded-xl bg-slate-50 px-4 py-5 text-center text-[10px] text-slate-400">No gallery images added yet.</div>}
  </section>;

  const metadataSection = <section id="metadata" className="card form-section scroll-mt-24">
    <h2 className="form-section-title">Metadata</h2><p className="form-section-desc">Optional search-engine metadata, with the requested character limits.</p>
    <div className="space-y-4"><div><label className="field-label" htmlFor="seoTitle">SEO title</label><input id="seoTitle" className="field" maxLength={70} value={values.seoTitle} onChange={(event) => update("seoTitle", event.target.value)} disabled={isLocked} placeholder="Product search title" /><div className="field-hint text-right">{values.seoTitle.length}/70 characters</div></div><div><label className="field-label" htmlFor="seoDescription">SEO description</label><textarea id="seoDescription" className="textarea-field min-h-[90px] py-3" maxLength={160} value={values.seoDescription} onChange={(event) => update("seoDescription", event.target.value)} disabled={isLocked} placeholder="Short product description for search results" /><div className="field-hint text-right">{values.seoDescription.length}/160 characters</div></div></div>
  </section>;

  const stockPanel = <section id="stock" className="card form-section"><h2 className="form-section-title">Stock by store</h2><p className="form-section-desc">Stock balances are read-only here. Use inventory movements to adjust stock.</p>{!detail?.canViewInventory ? <div className="banner">Stock details are hidden because your role does not include inventory.view.</div> : detail?.variants?.length ? <div className="space-y-4">{detail.variants.map((variant) => <div key={variant.id}><div className="mb-2 text-[11px] font-semibold text-slate-700">{variant.label} <span className="font-mono font-normal text-slate-400">· {variant.sku}</span>{variant.retired ? <span className="ml-2 rounded-full bg-slate-100 px-2 py-0.5 text-[9px] font-semibold text-slate-500">Retired · history kept</span> : null}</div>{variant.storeStock.length ? <div className="overflow-x-auto rounded-lg border border-slate-100"><table className="data-table min-w-[700px]"><thead><tr><th>Store</th><th>On hand</th><th>Reserved</th><th>Available</th><th>Pending inspection</th><th>Damaged</th></tr></thead><tbody>{variant.storeStock.map((stock) => <tr key={stock.storeId}><td>{stock.storeName} · {stock.storeCode}</td><td>{stock.onHand}</td><td>{stock.reserved}</td><td>{stock.available}</td><td>{stock.pendingInspection}</td><td>{stock.damaged}</td></tr>)}</tbody></table></div> : <div className="rounded-lg bg-slate-50 px-3 py-2 text-[10px] text-slate-400">No stock recorded.</div>}<a className="mt-2 inline-block text-link" href={`/inventory/variants/${variant.id}/movements`}>View movement history <span aria-hidden="true">→</span></a></div>)}</div> : <div className="rounded-lg bg-slate-50 p-4 text-[11px] text-slate-400">No variants available.</div>}</section>;

  const historyPanel = <section id="history" className="card form-section"><h2 className="form-section-title">History</h2><p className="form-section-desc">Product changes and variant purchase-cost history are preserved with transaction snapshots.</p>{detail?.activity?.length ? <div className="divide-y divide-slate-100">{detail.activity.map((event) => <div key={event.id} className="py-3 first:pt-0"><div className="flex flex-wrap items-center justify-between gap-2"><span className="text-[11px] font-semibold text-slate-700">{event.action}</span><span className="text-[10px] text-slate-400">{formatActivityDate(event.occurredAt)}</span></div><div className="mt-1 text-[10px] text-slate-500">{event.actorLabel}{event.reason ? ` · ${event.reason}` : ""}</div></div>)}</div> : <div className="rounded-lg bg-slate-50 p-4 text-[11px] text-slate-400">No product activity recorded yet.</div>}{canViewCosts ? <div className="mt-5"><h3 className="mb-2 text-[11px] font-bold text-slate-700">Purchase-cost changes</h3>{detail?.variants?.map((variant) => <div key={variant.id} className="mb-3 rounded-lg border border-slate-100 p-3"><div className="text-[10px] font-semibold text-slate-600">{variant.label} · {variant.sku}{variant.effectiveCost ? ` · Effective ${formatBDT(variant.effectiveCost)}` : " · Not set"}</div>{variant.costEvents?.length ? <div className="mt-2 space-y-1">{variant.costEvents.map((event) => <div key={event.id} className="text-[10px] text-slate-500">{formatActivityDate(event.changedAt)} · {event.previous ? formatBDT(event.previous) : "Not set"} → {event.next ? formatBDT(event.next) : "Not set"}{event.reason ? ` · ${event.reason}` : ""}</div>)}</div> : <div className="mt-1 text-[10px] text-slate-400">No cost changes recorded.</div>}</div>)}<a className="text-link" href={`/inventory?q=${encodeURIComponent(values.baseSku)}`}>Open inventory movement history <span aria-hidden="true">→</span></a></div> : null}</section>;

  return <>
    {archived ? <div className="banner banner-warning mb-4"><span>This product is archived and read-only. Restore it as Inactive before editing.{canRestore ? <button className="ml-auto button button-secondary !min-h-[32px] !px-3" type="button" onClick={() => void restoreArchived()} disabled={busy}><RotateCcw size={13} />Restore as Inactive</button> : null}</span></div> : null}
    <form onSubmit={submit} className="space-y-4" noValidate={false}>
      {mode === "create" ? <div className="grid gap-4 lg:grid-cols-[180px_minmax(0,1fr)]">
        <nav className="sticky top-[82px] z-10 -mx-1 flex h-fit gap-1 overflow-x-auto rounded-xl border border-slate-200 bg-white p-1 lg:mx-0 lg:flex-col lg:overflow-visible" aria-label="Product form sections"><div className="hidden px-3 py-2 text-[9px] font-bold uppercase tracking-[0.12em] text-slate-400 lg:block">On this page</div>{sections.map((section) => <a key={section.id} className="shrink-0 rounded-lg px-3 py-2 text-left text-[10px] font-semibold text-slate-500 transition hover:bg-[#f3f7f3] hover:text-[#315a40]" href={`#${section.id}`}>{section.label}</a>)}</nav>
        <div className="space-y-4">{basicSection}{pricingSection}{variantSection}{imagesSection}{metadataSection}</div>
      </div> : <>
        <nav className="flex gap-1 overflow-x-auto rounded-xl border border-slate-200 bg-white p-1" aria-label="Product detail tabs">{editTabs.map((tab) => <button key={tab.id} className={`shrink-0 rounded-lg px-4 py-2.5 text-[11px] font-semibold ${activePanel === tab.id ? "bg-[#e7f2e9] text-[#174b3a]" : "text-slate-500 hover:bg-slate-50"}`} type="button" onClick={() => setActivePanel(tab.id)}>{tab.label}</button>)}</nav>
        {activePanel === "details" ? <div className="space-y-4">{basicSection}{pricingSection}{metadataSection}</div> : null}
        {activePanel === "variants" ? <div className="space-y-4">{variantSection}</div> : null}
        {activePanel === "images" ? imagesSection : null}
        {activePanel === "stock" ? stockPanel : null}
        {activePanel === "history" ? historyPanel : null}
      </>}
      {message ? <div role="status" className={`banner ${message.toLowerCase().includes("created") || message.toLowerCase().includes("updated") || message.includes("restored") ? "" : "banner-error"}`}>{message}</div> : null}
      {!isLocked && (mode === "create" || ["details", "variants", "images"].includes(activePanel)) ? <div className="sticky bottom-3 z-20 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white/95 p-3 shadow-soft backdrop-blur">
        {mode === "create" ? <button className="button button-quiet" type="button" onClick={cancel}><ArrowLeft size={15} />Cancel</button> : <button className="button button-quiet" type="button" disabled={!isDirty || busy} onClick={discard}><RotateCcw size={14} />Discard changes</button>}
        <div className="ml-auto flex flex-wrap gap-2"><button className="button button-primary min-w-[145px]" type="submit" disabled={busy || savingCheck}>{busy || savingCheck ? <LoaderCircle size={15} className="animate-spin" /> : mode === "create" ? <Check size={15} /> : <Save size={15} />}{savingCheck ? "Checking…" : busy ? "Saving…" : mode === "create" ? "Save product" : "Save changes"}</button>{mode === "create" ? <button className="button button-secondary" data-intent="another" type="submit" disabled={busy || savingCheck}>Save &amp; Create Another</button> : null}</div>
      </div> : null}
    </form>
    {review ? <div className="fixed inset-0 z-[85] grid place-items-center bg-slate-950/50 p-4"><div className="w-full max-w-2xl rounded-2xl bg-white p-5 shadow-2xl" role="dialog" aria-modal="true" aria-labelledby="variant-review-title"><div className="flex items-start justify-between gap-3"><div><h2 id="variant-review-title" className="text-[16px] font-bold text-[#24392d]">Review attribute &amp; variant changes</h2><p className="mt-1 text-[11px] leading-5 text-slate-500">Variants with recorded history or stock are kept and retired. Other removed variants will be removed. Product and order snapshots remain unchanged.</p></div><button className="icon-button !min-h-8 !min-w-8" type="button" aria-label="Close review" onClick={() => setReview(null)}><X size={15} /></button></div><div className="mt-4 grid gap-3 sm:grid-cols-2"><div className="rounded-xl border border-emerald-100 bg-emerald-50/50 p-3"><div className="text-[10px] font-bold uppercase tracking-wide text-emerald-800">Kept · {review.kept.length}</div><div className="mt-2 max-h-36 space-y-1 overflow-auto text-[10px] text-slate-600">{review.kept.length ? review.kept.map((item) => <div key={item}>{item}</div>) : <div className="text-slate-400">None</div>}</div></div><div className="rounded-xl border border-blue-100 bg-blue-50/50 p-3"><div className="text-[10px] font-bold uppercase tracking-wide text-blue-800">New · {review.added.length}</div><div className="mt-2 max-h-36 space-y-1 overflow-auto text-[10px] text-slate-600">{review.added.length ? review.added.map((item) => <div key={item}>{item}</div>) : <div className="text-slate-400">None</div>}</div></div><div className="rounded-xl border border-amber-100 bg-amber-50/50 p-3"><div className="text-[10px] font-bold uppercase tracking-wide text-amber-800">Removed · {review.removed.length}</div><div className="mt-2 max-h-36 space-y-1 overflow-auto text-[10px] text-slate-600">{review.removed.length ? review.removed.map((item) => <div key={item}>{item}</div>) : <div className="text-slate-400">None</div>}</div></div><div className="rounded-xl border border-rose-100 bg-rose-50/50 p-3"><div className="text-[10px] font-bold uppercase tracking-wide text-rose-800">Will be deactivated · {review.deactivated.length}</div><div className="mt-2 max-h-36 space-y-1 overflow-auto text-[10px] text-slate-600">{review.deactivated.length ? review.deactivated.map((item) => <div key={item}>{item}</div>) : <div className="text-slate-400">None</div>}</div></div></div><div className="mt-5 flex justify-end gap-2"><button className="button button-quiet" type="button" onClick={() => setReview(null)}>Cancel</button><button className="button button-primary" type="button" onClick={confirmReviewAndSave}><Check size={14} />Continue and save</button></div></div></div> : null}
    {brandModal ? <div className="fixed inset-0 z-[80] grid place-items-center bg-slate-950/45 p-4"><div className="w-full max-w-md rounded-2xl bg-white p-5 shadow-2xl" role="dialog" aria-modal="true" aria-labelledby="brand-modal-title"><div className="flex items-start justify-between"><div><h3 id="brand-modal-title" className="text-[15px] font-bold text-[#253a2e]">Add brand</h3><p className="mt-1 text-[11px] text-slate-500">Create an active brand and add it to this product.</p></div><button className="icon-button !min-h-8 !min-w-8" type="button" onClick={() => setBrandModal(false)} aria-label="Close"><X size={15} /></button></div><div className="mt-4"><label className="field-label" htmlFor="newBrand">Brand name</label><input id="newBrand" className="field" maxLength={100} value={brandName} onChange={(event) => setBrandName(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); void addBrand(); } }} autoFocus /></div>{brandMessage ? <div className={`mt-3 banner ${brandMessage.includes("added") ? "" : "banner-error"}`} role="status">{brandMessage}</div> : null}<div className="mt-5 flex justify-end gap-2"><button className="button button-quiet" type="button" disabled={brandBusy} onClick={() => setBrandModal(false)}>Cancel</button><button className="button button-primary" type="button" disabled={brandBusy} onClick={() => void addBrand()}>{brandBusy ? <LoaderCircle size={14} className="animate-spin" /> : <Plus size={14} />}Create brand</button></div></div></div> : null}
  </>;
}
