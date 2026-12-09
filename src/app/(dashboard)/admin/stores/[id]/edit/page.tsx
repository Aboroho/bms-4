import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { PageHeader } from "@/components/shared/page-header";
import { StoreForm } from "@/features/stores/components/store-form";
import { getStore } from "@/features/stores/queries";
import { requirePermission } from "@/lib/auth/session";

export default async function EditStorePage({ params }: { params: Promise<{ id: string }> }) {
  const actor = await requirePermission("stores.manage");
  const { id } = await params;
  const store = await getStore(actor, id);
  if (!store) notFound();
  return <>
    <PageHeader eyebrow="Administration / Stores" title="Edit store" description={`Update location details for ${store.name}.`} action={<Link href={`/admin/stores/${store.id}`} className="button button-secondary"><ArrowLeft size={15} />Store details</Link>} />
    <StoreForm initial={{ id: store.id, code: store.code, name: store.name, type: store.type, address: store.address ?? "", phone: store.phone ?? "", status: store.status }} />
  </>;
}
