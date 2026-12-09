import Link from "next/link";
import { ChevronLeft, ChevronRight, PackagePlus, Plus } from "lucide-react";
import { PageHeader } from "@/components/shared/page-header";
import { SearchToolbar } from "@/components/shared/search-toolbar";
import { StatusBadge } from "@/components/shared/status-badge";
import { EmptyState } from "@/components/shared/empty-state";
import { requirePermission } from "@/lib/auth/session";
import { getProducts } from "@/features/catalog/queries";
import { formatBDT } from "@/lib/money";

export default async function ProductsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const actor = await requirePermission("products.view");
  const params = await searchParams;
  const query = typeof params.q === "string" ? params.q : "";
  const status = typeof params.status === "string" ? params.status : "ALL";
  const page = Number(params.page ?? "1") || 1;
  const data = await getProducts(actor, { query, status, page });
  const canCreate = actor.isAdministrator || actor.permissions.has("products.create");
  const canViewCosts = actor.isAdministrator || actor.permissions.has("costs.view");
  return (
    <>
      <PageHeader eyebrow="Catalog" title="Products" description="Manage product details, pricing, variants and manually maintained current cost." action={canCreate ? <Link href="/products/new" className="button button-primary"><Plus size={16} />Add product</Link> : undefined} />
      <SearchToolbar placeholder="Search title, base SKU or variant SKU…" query={query}>
        <form action="" className="flex items-center gap-2"><select className="select-field !w-auto !min-w-[138px]" name="status" defaultValue={status} aria-label="Filter product status"><option value="ALL">All statuses</option><option value="ACTIVE">Active</option><option value="INACTIVE">Inactive</option><option value="ARCHIVED">Archived</option></select><button className="button button-secondary" type="submit">Apply</button></form>
        <span className="text-[11px] text-slate-400">{data.count} products</span>
      </SearchToolbar>
      <div className="card overflow-hidden">
        {data.rows.length ? <div className="divide-y divide-slate-100">
          {data.rows.map((product) => {
            const activeCount = product.variants.filter((variant) => variant.status === "ACTIVE").length;
            return <details key={product.id} className="group">
              <summary className="flex min-h-[84px] cursor-pointer list-none items-center gap-4 px-4 py-3 transition hover:bg-slate-50/70 sm:px-5">
                <span className="grid h-12 w-12 shrink-0 place-items-center overflow-hidden rounded-xl border border-slate-100 bg-[#f2f5f2] text-[#61806b]" style={product.primaryImageUrl ? { backgroundImage: `url(${JSON.stringify(product.primaryImageUrl).slice(1,-1)})`, backgroundSize: "cover", backgroundPosition: "center" } : {}} aria-label={product.primaryImageUrl ? `Image of ${product.title}` : undefined}>{product.primaryImageUrl ? <span className="sr-only">{product.title}</span> : <PackagePlus size={18} />}</span>
                <span className="min-w-0 flex-1"><span className="block truncate text-[13px] font-semibold text-[#25392f]">{product.title}</span><span className="mt-1 flex flex-wrap gap-x-2 text-[10px] text-slate-400"><span>{product.baseSku}</span><span>·</span><span>{product.category?.name ?? "Uncategorised"}</span>{product.brand ? <><span>·</span><span>{product.brand.name}</span></> : null}</span></span>
                <span className="hidden text-right sm:block"><span className="block text-[12px] font-semibold text-slate-700">{formatBDT(product.discountPrice ?? product.sellingPrice)}</span><span className="mt-1 block text-[10px] text-slate-400">{activeCount}/{product.variants.length} active variants</span></span>
                {canViewCosts ? <span className="hidden min-w-[94px] text-right md:block"><span className="block text-[10px] text-slate-400">Current cost</span><span className="mt-1 block text-[11px] font-semibold text-slate-600">{product.currentCost ? formatBDT(product.currentCost) : "Unvalued"}</span></span> : null}
                <StatusBadge status={product.status} />
                <ChevronRight size={16} className="shrink-0 text-slate-400 transition group-open:rotate-90" />
              </summary>
              <div className="bg-[#fafcfb] px-4 pb-4 pt-1 sm:px-5">
                <div className="overflow-x-auto rounded-lg border border-slate-100 bg-white">
                  <table className="data-table"><thead><tr><th>Variant</th><th>SKU</th><th>List price</th><th>Sale price</th>{canViewCosts ? <th>Current cost</th> : null}<th>Status</th></tr></thead><tbody>
                    {product.variants.map((variant) => <tr key={variant.id}><td><div className="cell-primary">{variant.label}</div><div className="cell-secondary">{variant.attributes.join(" · ") || "Default variant"}</div></td><td>{variant.sku}</td><td>{formatBDT(variant.sellingPrice ?? product.sellingPrice)}</td><td>{formatBDT(variant.discountPrice ?? product.discountPrice ?? variant.sellingPrice ?? product.sellingPrice)}</td>{canViewCosts ? <td>{variant.costMode === "OVERRIDE" ? variant.currentCost ? formatBDT(variant.currentCost) : "Unvalued" : product.currentCost ? formatBDT(product.currentCost) : "Unvalued"}</td> : null}<td><StatusBadge status={variant.status} /></td></tr>)}
                  </tbody></table>
                </div>
                <div className="mt-3 flex justify-end"><Link href={`/products/${product.id}`} className="text-link">View / edit product <ChevronRight size={13} className="inline" /></Link></div>
              </div>
            </details>;
          })}
        </div> : <EmptyState title={query ? "No matching products" : "No products yet"} description={query ? "Try another title or SKU." : "Add the first product to build your catalog. The server creates its default variant and records any current cost change."} action={canCreate ? <Link href="/products/new" className="button button-primary"><Plus size={15} />Add product</Link> : undefined} icon={<PackagePlus size={19} />} />}
        {data.rows.length ? <div className="flex items-center justify-between border-t border-slate-100 px-4 py-3 text-[10px] text-slate-400"><span>Page {data.page} of {data.pageCount}</span><div className="flex gap-2">{data.page > 1 ? <Link href={`?q=${encodeURIComponent(query)}&status=${status}&page=${data.page - 1}`} className="button button-secondary !min-h-[34px] !px-2.5"><ChevronLeft size={14} />Previous</Link> : null}{data.page < data.pageCount ? <Link href={`?q=${encodeURIComponent(query)}&status=${status}&page=${data.page + 1}`} className="button button-secondary !min-h-[34px] !px-2.5">Next<ChevronRight size={14} /></Link> : null}</div></div> : null}
      </div>
    </>
  );
}
