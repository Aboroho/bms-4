import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { PageHeader } from "@/components/shared/page-header";
import { SupplierForm } from "@/features/suppliers/components/supplier-form";
import { requirePermission } from "@/lib/auth/session";

export default async function NewSupplierPage() {
  await requirePermission("suppliers.manage");
  return <>
    <PageHeader eyebrow="Purchasing / Suppliers" title="Add supplier" description="Create a supplier directory record. This does not create a purchase or stock movement." action={<Link href="/suppliers" className="button button-secondary"><ArrowLeft size={15} />Supplier list</Link>} />
    <SupplierForm />
  </>;
}
