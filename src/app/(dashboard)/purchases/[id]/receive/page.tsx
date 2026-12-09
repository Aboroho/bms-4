import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { PageHeader } from "@/components/shared/page-header";
import { ReceiveForm } from "@/features/purchasing/components/receive-form";
import { requirePermission } from "@/lib/auth/session";
import { hasPermission } from "@/lib/permissions/check";
import { prisma } from "@/lib/db";

export default async function ReceivePurchasePage({ params }: { params: Promise<{ id: string }> }) {
  const actor = await requirePermission("purchases.receive");
  if (!actor.isAdministrator && !actor.permissions.has("costs.view")) return <div className="banner banner-error">Receiving actual unit cost requires the costs.view permission. Ask an administrator for access.</div>;
  const { id } = await params;
  const purchase = await prisma.purchase.findUnique({ where: { id }, include: { lines: { orderBy: { productTitle: "asc" } } } });
  if (!purchase) notFound();
  const canAccessPurchaseStore = actor.isAdministrator || actor.assignedStoreIds.includes(purchase.storeId);
  if (!canAccessPurchaseStore) return <div className="banner banner-error">You do not have access to this purchase&apos;s receiving store.</div>;
  const stores = await prisma.store.findMany({ where: actor.isAdministrator ? { status: "ACTIVE" } : { id: { in: actor.assignedStoreIds }, status: "ACTIVE" }, select: { id: true, name: true }, orderBy: { name: "asc" } });
  if (["RECEIVED", "CANCELLED"].includes(purchase.status)) return <><PageHeader eyebrow="Purchasing / Receive" title="Purchase not open" description="This purchase is already complete or cancelled." action={<Link href={`/purchases/${purchase.id}`} className="button button-secondary"><ArrowLeft size={15} />Back to purchase</Link>} /><div className="banner banner-warning">No more stock can be received against this purchase.</div></>;
  return <><PageHeader eyebrow={`Purchases / ${purchase.number}`} title="Receive stock" description="Set the receiving store, quantity received and actual unit cost for each line." action={<Link href={`/purchases/${purchase.id}`} className="button button-secondary"><ArrowLeft size={15} />Purchase details</Link>} /><ReceiveForm purchaseId={purchase.id} purchaseNumber={purchase.number} stores={stores} defaultStoreId={purchase.storeId} canOverReceive={hasPermission(actor, "purchases.receive_over")} lines={purchase.lines.map((line) => ({ purchaseLineId: line.id, sku: line.sku, productTitle: line.productTitle, variantLabel: line.variantLabel, quantityOrdered: line.quantityOrdered, quantityReceived: line.quantityReceived, plannedUnitCost: line.plannedUnitCost?.toString() ?? null }))} /></>;
}
