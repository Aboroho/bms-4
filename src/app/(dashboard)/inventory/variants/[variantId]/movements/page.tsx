import Link from "next/link";
import { ArrowLeft, Package } from "lucide-react";
import { notFound } from "next/navigation";
import { PageHeader } from "@/components/shared/page-header";
import { StatusBadge } from "@/components/shared/status-badge";
import { EmptyState } from "@/components/shared/empty-state";
import { prisma } from "@/lib/db";
import { requirePermission } from "@/lib/auth/session";
import { accessibleStoreIds } from "@/lib/stores/scope";
import { getStoreContext } from "@/lib/stores/context";

export default async function VariantMovementHistoryPage({ params }: { params: Promise<{ variantId: string }> }) {
  const actor = await requirePermission("inventory.view");
  const canViewProducts = actor.isAdministrator || actor.permissions.has("products.view");
  const { variantId } = await params;
  const store = await getStoreContext(actor);
  const accessibleIds = accessibleStoreIds(actor, store.selectedStoreId);
  const [variant, movements] = await Promise.all([
    prisma.variant.findUnique({ where: { id: variantId }, select: { id: true, sku: true, label: true, product: { select: { id: true, title: true, baseSku: true } } } }),
    prisma.inventoryMovement.findMany({
      where: { variantId, ...(accessibleIds === null ? {} : { storeId: { in: accessibleIds } }) },
      orderBy: { occurredAt: "desc" }, take: 200,
      select: { id: true, type: true, bucket: true, quantity: true, resultingBalance: true, referenceType: true, referenceId: true, reason: true, note: true, actorLabel: true, occurredAt: true, store: { select: { name: true, code: true } } },
    }),
  ]);
  if (!variant) notFound();
  return <>
    <PageHeader eyebrow="Inventory / Movement history" title={variant.product.title} description={`${variant.label} · ${variant.sku} · Base SKU ${variant.product.baseSku}`} action={canViewProducts ? <Link href={`/products/${variant.product.id}`} className="button button-secondary"><ArrowLeft size={14} />Product details</Link> : undefined} />
    <div className="card overflow-hidden">
      {movements.length ? <div className="table-wrap"><table className="data-table min-w-[960px]"><thead><tr><th>When</th><th>Store</th><th>Movement</th><th>Bucket</th><th>Quantity</th><th>Resulting balance</th><th>Reference / reason</th><th>Recorded by</th></tr></thead><tbody>{movements.map((movement) => <tr key={movement.id}><td>{new Intl.DateTimeFormat("en-BD", { dateStyle: "medium", timeStyle: "short" }).format(movement.occurredAt)}</td><td>{movement.store.name} · {movement.store.code}</td><td><StatusBadge status={movement.type} /></td><td>{movement.bucket}</td><td className={movement.quantity < 0 ? "font-semibold text-rose-600" : "font-semibold text-emerald-700"}>{movement.quantity > 0 ? `+${movement.quantity}` : movement.quantity}</td><td>{movement.resultingBalance ?? "—"}</td><td><div className="font-semibold text-slate-600">{movement.referenceType ?? movement.reason ?? "Manual adjustment"}</div>{movement.referenceId ? <div className="cell-secondary">{movement.referenceId}</div> : null}{movement.note ? <div className="cell-secondary">{movement.note}</div> : null}</td><td>{movement.actorLabel}</td></tr>)}</tbody></table></div> : <EmptyState title="No movement history" description="No inventory movements have been recorded for this variant in your accessible stores." icon={<Package size={19} />} />}
      {movements.length === 200 ? <div className="border-t border-slate-100 px-4 py-3 text-[10px] text-slate-400">Showing the latest 200 movements.</div> : null}
    </div>
  </>;
}
