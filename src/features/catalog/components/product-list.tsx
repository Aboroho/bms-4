"use client";

/* eslint-disable @next/next/no-img-element */
import { Fragment, useEffect, useMemo, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Archive, Check, ChevronDown, ChevronRight, Eye, PackagePlus, Pencil, Plus, RotateCcw, Trash2, X } from "lucide-react";
import { StatusBadge } from "@/components/shared/status-badge";
import { EmptyState } from "@/components/shared/empty-state";
import { bulkSetProductStatusAction, permanentlyDeleteProductAction, setProductStatusAction } from "@/features/catalog/actions";
import type { getProducts } from "@/features/catalog/queries";
import { formatBDT } from "@/lib/money";

type ProductListData = Awaited<ReturnType<typeof getProducts>>;
type ProductRow = ProductListData["rows"][number];
type FilterOptions = { categories: { id: string; label: string; status: string }[]; brands: { id: string; name: string; status: string }[] };
type Props = {
  data: ProductListData;
  filters: FilterOptions;
  query: string;
  status: string;
  categoryId: string;
  brandId: string;
  minPrice: string;
  maxPrice: string;
  discount: string;
  canCreate: boolean;
  canEdit: boolean;
  canArchive: boolean;
  canRestore: boolean;
  canDelete: boolean;
  canViewCosts: boolean;
  canViewInventory: boolean;
};

function ProductThumb({ sources, title, small = false }: { sources: (string | null | undefined)[]; title: string; small?: boolean }) {
  const usableSources = sources.filter((source): source is string => Boolean(source));
  const sourceKey = usableSources.join("\n");
  const [sourceIndex, setSourceIndex] = useState(0);
  useEffect(() => setSourceIndex(0), [sourceKey]);
  const src = usableSources[sourceIndex];
  return <span className={`grid shrink-0 place-items-center overflow-hidden rounded-xl border border-[#e9eeea] bg-[#f3f6f3] text-[#789082] ${small ? "h-10 w-10 rounded-lg" : "h-12 w-12"}`} aria-label={src ? `Image of ${title}` : undefined}>{src ? <img className="h-full w-full object-cover" src={src} alt={title} onError={() => setSourceIndex((current) => Math.min(current + 1, usableSources.length))} /> : <PackagePlus size={small ? 15 : 18} />}</span>;
}

function Highlight({ text, query }: { text: string; query: string }) {
  if (!query) return <>{text}</>;
  const index = text.toLowerCase().indexOf(query.toLowerCase());
  if (index < 0) return <>{text}</>;
  return <>{text.slice(0, index)}<mark className="rounded bg-amber-100 px-0.5 text-amber-900">{text.slice(index, index + query.length)}</mark>{text.slice(index + query.length)}</>;
}

function variantPriceDiff(product: ProductRow) {
  const base = Number(product.sellingPrice);
  const amounts = product.variants.map((variant) => Number(variant.sellingPrice || product.sellingPrice)).filter(Number.isFinite);
  if (!amounts.length) return null;
  const magnitude = Math.max(...amounts.map((price) => Math.abs(price - base)));
  return magnitude > 0.005 ? magnitude : null;
}

export function ProductList({ data, filters, query, status, categoryId, brandId, minPrice, maxPrice, discount, canCreate, canEdit, canArchive, canRestore, canDelete, canViewCosts, canViewInventory }: Props) {
  const router = useRouter();
  const [expandedId, setExpandedId] = useState<string | null>(() => data.rows.find((row) => row.matchingVariantId)?.id ?? null);
  const [selected, setSelected] = useState<string[]>([]);
  const [busy, startTransition] = useTransition();
  const [notice, setNotice] = useState("");
  const selectedRows = useMemo(() => data.rows.filter((row) => selected.includes(row.id)), [data.rows, selected]);
  const allSelected = data.rows.length > 0 && data.rows.every((row) => selected.includes(row.id));

  useEffect(() => {
    const matching = data.rows.find((row) => row.matchingVariantId)?.id ?? null;
    setExpandedId(matching);
    setSelected([]);
  }, [data.rows, query, status]);

  function runStatus(product: ProductRow, next: "ACTIVE" | "INACTIVE" | "ARCHIVED") {
    const warning = next === "ARCHIVED"
      ? `Archive “${product.title}”? It will be hidden from operational pickers.${product.hasStock ? " This product still has stock; inventory will be preserved." : ""}`
      : next === "INACTIVE" && product.status === "ARCHIVED"
        ? `Restore “${product.title}” as Inactive?`
        : `${next === "ACTIVE" ? "Activate" : "Deactivate"} “${product.title}”?`;
    if (!window.confirm(warning)) return;
    setNotice("");
    startTransition(async () => {
      const result = await setProductStatusAction(product.id, next);
      setNotice(result.message);
      if (result.ok) router.refresh();
    });
  }

  function runBulk(next: "ACTIVE" | "INACTIVE" | "ARCHIVED") {
    if (!selected.length) return;
    const archivedCount = selectedRows.filter((row) => row.status === "ARCHIVED").length;
    const stockCount = selectedRows.filter((row) => row.hasStock).length;
    const message = next === "ARCHIVED"
      ? `Archive ${selected.length} selected products? ${stockCount ? `${stockCount} still have stock; inventory will be preserved.` : ""}`
      : next === "INACTIVE" && archivedCount
        ? `Restore ${archivedCount} archived product(s) as Inactive and deactivate the rest?`
        : `${next === "ACTIVE" ? "Activate" : "Deactivate"} ${selected.length} selected products?`;
    if (!window.confirm(message)) return;
    setNotice("");
    startTransition(async () => {
      const result = await bulkSetProductStatusAction(selected, next);
      setNotice(result.message);
      if (result.ok) setSelected([]);
      router.refresh();
    });
  }

  function deleteProduct(product: ProductRow) {
    if (product.hasTransactionHistory || product.hasStock) return;
    if (!window.confirm(`Permanently delete “${product.title}”? This cannot be undone.`)) return;
    startTransition(async () => {
      const result = await permanentlyDeleteProductAction(product.id);
      setNotice(result.message);
      router.refresh();
    });
  }

  return <>
    <div className="card p-4 sm:p-5">
      <form action="" method="get" className="grid gap-3 lg:grid-cols-[minmax(220px,1.6fr)_repeat(5,minmax(125px,1fr))_auto]">
        <label className="relative block"><span className="sr-only">Search products</span><input className="field !pl-3" name="q" defaultValue={query} placeholder="Search title, base SKU or variant SKU…" /></label>
        <label><span className="sr-only">Filter category and subcategories</span><select className="select-field" name="category" defaultValue={categoryId}><option value="">All categories</option>{filters.categories.map((category) => <option key={category.id} value={category.id}>{category.label}{category.status !== "ACTIVE" ? ` · ${category.status.toLowerCase()}` : ""}</option>)}</select></label>
        <label><span className="sr-only">Filter brand</span><select className="select-field" name="brand" defaultValue={brandId}><option value="">All brands</option>{filters.brands.map((brand) => <option key={brand.id} value={brand.id}>{brand.name}{brand.status !== "ACTIVE" ? ` · ${brand.status.toLowerCase()}` : ""}</option>)}</select></label>
        <label><span className="sr-only">Minimum selling price</span><input className="field" name="min" type="number" min="0" step="0.01" defaultValue={minPrice} placeholder="Price from" /></label>
        <label><span className="sr-only">Maximum selling price</span><input className="field" name="max" type="number" min="0" step="0.01" defaultValue={maxPrice} placeholder="Price to" /></label>
        <label><span className="sr-only">Discount filter</span><select className="select-field" name="discount" defaultValue={discount}><option value="">Any discount</option><option value="YES">Discounted</option><option value="NO">No discount</option></select></label>
        <input type="hidden" name="status" value={status} />
        <button className="button button-secondary !min-h-[42px]" type="submit">Apply</button>
        {(query || categoryId || brandId || minPrice || maxPrice || discount) ? <Link className="button button-quiet !min-h-[42px] lg:col-start-7" href={`/products?status=${status}`}>Clear filters</Link> : null}
      </form>
    </div>

    <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
      <nav aria-label="Product status" className="flex flex-wrap gap-1 rounded-xl border border-[#e8ede9] bg-white p-1">
        {(["ALL", "ACTIVE", "INACTIVE", "ARCHIVED"] as const).map((tab) => (
          <Link key={tab} href={{ pathname: "/products", query: { ...(query ? { q: query } : {}), ...(categoryId ? { category: categoryId } : {}), ...(brandId ? { brand: brandId } : {}), ...(minPrice ? { min: minPrice } : {}), ...(maxPrice ? { max: maxPrice } : {}), ...(discount ? { discount } : {}), status: tab } }} className={`rounded-lg px-3 py-2 text-[11px] font-semibold transition ${status === tab ? "bg-[#e7f2e9] text-[#174b3a]" : "text-slate-500 hover:bg-slate-50"}`}>{tab === "ALL" ? "All" : tab.charAt(0) + tab.slice(1).toLowerCase()}</Link>
        ))}
      </nav>
      <div className="text-[11px] text-slate-500">{data.count} {data.count === 1 ? "product" : "products"}</div>
    </div>

    {selected.length && (canEdit || canArchive || canRestore) ? <div className="mt-3 flex flex-wrap items-center gap-2 rounded-xl border border-[#dce8df] bg-[#f3f8f4] p-3">
      <span className="mr-auto text-[11px] font-semibold text-[#355c45]">{selected.length} selected</span>
      {canEdit ? <button className="button button-secondary !min-h-[34px] !px-3" disabled={busy || selectedRows.some((row) => row.status === "ARCHIVED")} onClick={() => runBulk("ACTIVE")} type="button"><Check size={14} />Activate</button> : null}
      {canEdit || canRestore ? <button className="button button-secondary !min-h-[34px] !px-3" disabled={busy || !selectedRows.length || selectedRows.some((row) => row.status === "ARCHIVED" ? !canRestore : !canEdit)} onClick={() => runBulk("INACTIVE")} type="button">Deactivate / restore</button> : null}
      {canArchive ? <button className="button button-danger !min-h-[34px] !px-3" disabled={busy} onClick={() => runBulk("ARCHIVED")} type="button"><Archive size={14} />Archive</button> : null}
      <button className="button button-quiet !min-h-[34px] !px-3" onClick={() => setSelected([])} type="button"><X size={14} />Clear</button>
    </div> : null}

    <div className="card mt-3 overflow-hidden">
      {data.rows.length ? <div className="table-wrap"><table className="data-table min-w-[1180px]">
        <thead><tr>
          <th className="w-10"><input aria-label="Select all products on this page" type="checkbox" checked={allSelected} onChange={(event) => setSelected(event.target.checked ? data.rows.map((row) => row.id) : [])} /></th>
          <th>Product / brand</th><th>Base SKU</th><th>Category path</th><th>Selling price</th><th>Discount price</th><th>Variants</th>{canViewCosts ? <th>Purchase cost</th> : null}<th>Status</th><th>Actions</th>
        </tr></thead>
        <tbody>{data.rows.map((product) => {
          const diff = variantPriceDiff(product);
          const discounted = product.discountPrice;
          const expanded = expandedId === product.id;
          return <Fragment key={product.id}>
            <tr className={expanded ? "bg-[#fbfdfb]" : ""}>
              <td><input aria-label={`Select ${product.title}`} type="checkbox" checked={selected.includes(product.id)} onChange={(event) => setSelected((current) => event.target.checked ? [...new Set([...current, product.id])] : current.filter((id) => id !== product.id))} /></td>
              <td><div className="flex min-w-[210px] items-center gap-3"><button aria-label={`${expanded ? "Collapse" : "Expand"} variants for ${product.title}`} className="grid h-7 w-7 shrink-0 place-items-center rounded-md text-slate-400 hover:bg-slate-100" onClick={() => setExpandedId(expanded ? null : product.id)} type="button">{expanded ? <ChevronDown size={15} /> : <ChevronRight size={15} />}</button><ProductThumb sources={[product.primaryImageUrl, ...product.images.map((image) => image.url)]} title={product.title} /><span className="min-w-0"><span className="block truncate font-semibold text-[#25392f]"><Highlight text={product.title} query={query} /></span><span className="mt-1 block truncate text-[10px] text-slate-400">{product.brand?.name ?? "No brand"}</span></span></div></td>
              <td className="font-mono text-[11px]"><Highlight text={product.baseSku} query={query} /></td>
              <td className="max-w-[210px] whitespace-normal text-[11px] text-slate-500">{product.categoryPath}</td>
              <td><div className="font-semibold text-slate-700">{formatBDT(product.sellingPrice)}</div>{diff ? <span className="mt-1 inline-flex rounded-full bg-[#f3f7f2] px-2 py-0.5 text-[9px] font-semibold text-[#51735b]">Variants ±{formatBDT(diff)}</span> : null}</td>
              <td>{discounted ? <div className="font-semibold text-[#a75845]">{formatBDT(discounted)}</div> : product.variants.some((variant) => variant.discountPrice) ? <span className="rounded-full bg-[#fff4ee] px-2 py-1 text-[9px] font-semibold text-[#a75845]">Variant discounts</span> : <span className="text-slate-400">—</span>}</td>
              <td><span className="font-semibold text-slate-700">{product.activeVariantCount}/{product.variants.length}</span><span className="ml-1 text-[10px] text-slate-400">active</span></td>
              {canViewCosts ? <td>{product.currentCost ? formatBDT(product.currentCost) : <span className="text-slate-400">Not set</span>}</td> : null}
              <td><StatusBadge status={product.status} /></td>
              <td><div className="flex items-center gap-1.5">
                <Link href={`/products/${product.id}`} className="icon-button !min-h-8 !min-w-8" title={canEdit ? "View / edit product" : "View product"}><span className="sr-only">{canEdit ? "View or edit" : "View"}</span>{canEdit ? <Pencil size={14} /> : <Eye size={14} />}</Link>
                {product.status === "ARCHIVED" ? canRestore ? <button className="icon-button !min-h-8 !min-w-8" onClick={() => runStatus(product, "INACTIVE")} title="Restore as Inactive" type="button"><RotateCcw size={14} /></button> : null : canEdit ? <button className="icon-button !min-h-8 !min-w-8" onClick={() => runStatus(product, product.status === "ACTIVE" ? "INACTIVE" : "ACTIVE")} title={product.status === "ACTIVE" ? "Deactivate" : "Activate"} type="button">{product.status === "ACTIVE" ? <X size={14} /> : <Check size={14} />}</button> : null}
                {canArchive && product.status !== "ARCHIVED" ? <button className="icon-button !min-h-8 !min-w-8" onClick={() => runStatus(product, "ARCHIVED")} title="Archive product" type="button"><Archive size={14} /></button> : null}
                {canDelete ? <button className="icon-button !min-h-8 !min-w-8" disabled={!canViewInventory || product.hasTransactionHistory || product.hasStock || busy} onClick={() => deleteProduct(product)} title={!canViewInventory ? "Inventory view permission is required to verify a product can be permanently deleted." : product.hasTransactionHistory || product.hasStock ? "Products with recorded history or stock cannot be permanently deleted. Archive this product instead." : "Permanently delete product"} type="button"><Trash2 size={14} /></button> : null}
              </div></td>
            </tr>
            {expanded ? <tr key={`${product.id}-variants`}><td colSpan={canViewCosts ? 10 : 9} className="!p-0">
              <div className="bg-[#fafcfb] px-4 pb-4 pt-3 sm:px-8">
                <div className="mb-2 flex items-center justify-between gap-3"><div><div className="text-[11px] font-bold text-[#2b4235]">Variants <span className="font-normal text-slate-400">{product.variants.length} total · {product.activeVariantCount} active</span></div><div className="mt-1 text-[10px] text-slate-400">{product.baseSku} · {product.categoryPath}</div></div><Link href={`/products/${product.id}#variants`} className="text-link">Manage variants <ChevronRight className="inline" size={13} /></Link></div>
                <div className="overflow-x-auto rounded-lg border border-slate-100 bg-white"><table className="data-table min-w-[780px]"><thead><tr><th>Variant</th><th>SKU</th><th>Attributes</th><th>Selling price</th><th>Discount</th>{canViewCosts ? <th>Purchase cost</th> : null}<th>Status</th></tr></thead><tbody>{product.variants.map((variant) => {
                  const sale = variant.discountPrice ?? product.discountPrice;
                  return <tr key={variant.id} className={variant.matchingVariant ? "bg-amber-50/60" : ""}>
                    <td><div className="flex items-center gap-2"><ProductThumb sources={[variant.imageUrl, product.primaryImageUrl, ...product.images.map((item) => item.url)]} title={`${product.title} ${variant.label}`} small /><span className="font-semibold text-slate-700">{variant.label}</span></div></td>
                    <td className="font-mono text-[11px]"><Highlight text={variant.sku} query={query} />{variant.matchingVariant ? <span className="ml-2 rounded-full bg-amber-100 px-2 py-0.5 font-sans text-[9px] font-semibold text-amber-800">Match</span> : null}</td>
                    <td className="text-[11px] text-slate-500">{variant.attributes.join(" · ") || "Default variant"}</td>
                    <td>{formatBDT(variant.sellingPrice ?? product.sellingPrice)}</td><td>{sale ? formatBDT(sale) : <span className="text-slate-400">—</span>}</td>
                    {canViewCosts ? <td>{variant.currentCost ? formatBDT(variant.currentCost) : <span className="text-slate-400">Not set</span>}</td> : null}
                    <td><div className="flex flex-wrap items-center gap-1.5"><StatusBadge status={variant.status} />{variant.retired ? <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[9px] font-semibold text-slate-500">Retired · history kept</span> : null}</div></td>
                  </tr>;
                })}</tbody></table></div>
                <div className="mt-3 flex justify-end"><Link href={`/products/${product.id}`} className="button button-secondary !min-h-[34px] !px-3"><Pencil size={13} />View / edit product</Link></div>
              </div>
            </td></tr> : null}
          </Fragment>;
        })}</tbody>
      </table></div> : <EmptyState title={query || categoryId || brandId || minPrice || maxPrice || discount ? "No matching products" : "No products yet"} description={query || categoryId || brandId || minPrice || maxPrice || discount ? "Try changing the search terms or filters." : "Add your first product to start building the catalog."} action={canCreate ? <Link href="/products/new" className="button button-primary"><Plus size={15} />Add Product</Link> : undefined} icon={<PackagePlus size={19} />} />}
      {data.rows.length ? <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 px-4 py-3 text-[10px] text-slate-400"><span>Page {data.page} of {data.pageCount}</span><div className="flex gap-2">{data.page > 1 ? <Link href={{ pathname: "/products", query: { q: query, category: categoryId, brand: brandId, min: minPrice, max: maxPrice, discount, status, page: data.page - 1 } }} className="button button-secondary !min-h-[34px] !px-2.5">Previous</Link> : null}{data.page < data.pageCount ? <Link href={{ pathname: "/products", query: { q: query, category: categoryId, brand: brandId, min: minPrice, max: maxPrice, discount, status, page: data.page + 1 } }} className="button button-secondary !min-h-[34px] !px-2.5">Next<ChevronRight size={14} /></Link> : null}</div></div> : null}
    </div>
    {notice ? <div className="fixed bottom-5 right-5 z-50 max-w-[calc(100vw-40px)] rounded-xl border border-[#dce9df] bg-white px-4 py-3 text-[12px] font-semibold text-[#345c43] shadow-lg" role="status">{notice}</div> : null}
  </>;
}
