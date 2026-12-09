import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { PageHeader } from "@/components/shared/page-header";
import { StoreForm } from "@/features/stores/components/store-form";
import { requirePermission } from "@/lib/auth/session";

export default async function NewStorePage() {
  await requirePermission("stores.manage");
  return <>
    <PageHeader eyebrow="Administration / Stores" title="Add store" description="Create an operating location for inventory, purchases and orders." action={<Link href="/admin/stores" className="button button-secondary"><ArrowLeft size={15} />Store list</Link>} />
    <StoreForm />
  </>;
}
