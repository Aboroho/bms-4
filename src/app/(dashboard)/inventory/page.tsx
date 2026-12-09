import Link from "next/link";
import { AlertTriangle, ArrowDownUp, Boxes, ChevronRight, Package, Plus, ShieldAlert } from "lucide-react";
import { PageHeader } from "@/components/shared/page-header";
import { SearchToolbar } from "@/components/shared/search-toolbar";
import { StatCard } from "@/components/shared/stat-card";
import { StatusBadge } from "@/components/shared/status-badge";
import { EmptyState } from "@/components/shared/empty-state";
import { getActorAndStore } from "@/lib/stores/actor-context";
import { requirePermission } from "@/lib/auth/session";
import { getInventoryRows, getInventorySummary } from "@/features/inventory/queries";
import { formatBDT } from "@/lib/money";

export default async function InventoryPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const actor = await requirePermission("inventory.view");
  const { store } = await getActorAndStore();
  const params = await searchParams;
  const query = typeof params.q === "string" ? params.q : "";
  const [summary, rows] = await Promise.all([getInventorySummary(actor, store.selectedStoreId), getInventoryRows(actor, store.selectedStoreId, query)]);
  const canAdjust = actor.isAdministrator || actor.permissions.has("inventory.adjust");
  return <>
    <PageHeader eyebrow="Catalog & stock" title="Inventory" description={`Live stock balances${store.selectedStoreId ? ` · ${store.selectedStoreName}` : " · consolidated across accessible stores"}. Available equals on-hand minus reserved.`} action={canAdjust ? <Link href="/inventory/adjustments" className="button button-primary"><Plus size={16} />Adjust stock</Link> : undefined} />
    <div className="stat-grid">
      <StatCard label="On-hand units" value={summary.onHand.toLocaleString("en-BD")} footnote="Sellable stock in the selected scope" icon={<Boxes size={17} />} />
      <StatCard label="Reserved" value={summary.reserved.toLocaleString("en-BD")} footnote={`${summary.available.toLocaleString("en-BD")} available to sell`} icon={<ArrowDownUp size={17} />} tone="blue" />
      <StatCard label="Low stock" value={summary.lowStock.toLocaleString("en-BD")} footnote={`${summary.outOfStock.toLocaleString("en-BD")} out of stock · ${summary.negativeStock.toLocaleString("en-BD")} negative`} icon={<AlertTriangle size={17} />} tone="gold" />
      <StatCard label="Pending inspection" value={summary.pendingInspection.toLocaleString("en-BD")} footnote={`${summary.damaged.toLocaleString("en-BD")} damaged · ${summary.unvaluedUnits.toLocaleString("en-BD")} unvalued units`} icon={<ShieldAlert size={17} />} tone="rose" />
    </div>
    <div className="mt-4 flex flex-wrap items-center gap-2">
      <span className="rounded-full border border-slate-200 bg-white px-3 py-1.5 text-[10px] font-semibold text-slate-500">All stock</span>
      <span className="rounded-full border border-amber-200 bg-amber-50 px-3 py-1.5 text-[10px] font-semibold text-amber-700">Low stock · {summary.lowStock}</span>
      <span className="rounded-full border border-rose-200 bg-rose-50 px-3 py-1.5 text-[10px] font-semibold text-rose-700">Out of stock · {summary.outOfStock}</span>
      {summary.negativeStock ? <span className="rounded-full border border-red-200 bg-red-50 px-3 py-1.5 text-[10px] font-semibold text-red-700">Negative · {summary.negativeStock}</span> : null}
      {summary.valuation !== null ? <span className="ml-auto text-[11px] text-slate-500">Estimated on-hand valuation <strong className="ml-1 text-slate-700">{formatBDT(summary.valuation)}</strong>{summary.unvaluedUnits ? <span className="ml-2 text-amber-700">{summary.unvaluedUnits} units unvalued</span> : null}</span> : null}
    </div>
    <SearchToolbar placeholder="Search product or SKU…" query={query}><span className="text-[11px] text-slate-400">Showing up to 60 products</span></SearchToolbar>
    <div className="card overflow-hidden">
      {rows.length ? rows.map((product) => <details key={product.id} className="group border-b border-slate-100 last:border-0">
        <summary className="flex min-h-[69px] cursor-pointer list-none items-center gap-3 px-4 py-3 sm:px-5">
          <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-[#f0f5f1] text-[#547760]"><Package size={17} /></span>
          <span className="min-w-0 flex-1"><span className="block truncate text-[12px] font-semibold text-[#2a3d33]">{product.title}</span><span className="mt-1 block text-[10px] text-slate-400">{product.baseSku} · {product.category?.name ?? "Uncategorised"}{product.brand ? ` · ${product.brand.name}` : ""}</span></span>
          <span className="hidden text-right sm:block"><span className="block text-[12px] font-semibold text-slate-700">{product.variants.reduce((sum, variant) => sum + variant.available, 0).toLocaleString("en-BD")} available</span><span className="mt-1 block text-[10px] text-slate-400">{product.variants.length} variants</span></span>
          <ChevronRight size={15} className="text-slate-400 transition group-open:rotate-90" />
        </summary>
        <div className="overflow-x-auto bg-[#fafcfb] px-4 pb-4 sm:px-5"><table className="data-table min-w-[760px] rounded-lg border border-slate-100 bg-white"><thead><tr><th>Variant / SKU</th><th>On-hand</th><th>Reserved</th><th>Available</th><th>Pending inspection</th><th>Damaged</th><th>In transit</th>{summary.valuation !== null ? <th>Current cost</th> : null}</tr></thead><tbody>
          {product.variants.map((variant) => <tr key={variant.id}><td><div className="cell-primary">{variant.label}</div><div className="cell-secondary">{variant.sku}</div></td><td>{variant.onHand}</td><td>{variant.reserved}</td><td><span className={variant.available <= 0 ? "font-semibold text-rose-600" : variant.available <= (variant.lowStockThreshold ?? 5) ? "font-semibold text-amber-700" : "font-semibold text-emerald-700"}>{variant.available}</span></td><td>{variant.pendingInspection}</td><td>{variant.damaged}</td><td>{variant.inTransit}</td>{summary.valuation !== null ? <td>{variant.currentCost ? formatBDT(variant.currentCost) : <StatusBadge status="UNKNOWN" />}</td> : null}</tr>)}
        </tbody></table><div className="mt-3 flex justify-end"><Link href={`/inventory/variants/${product.variants[0]?.id}/movements`} className="text-link">Movement history <ChevronRight size={13} className="inline" /></Link></div></div>
      </details>) : <EmptyState title={query ? "No matching stock records" : "Inventory is empty"} description={query ? "Try another product title or SKU." : "Receive a purchase or create a product, then record opening stock through an audited adjustment."} icon={<Boxes size={19} />} />}
    </div>
  </>;
}
