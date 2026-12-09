import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { PageHeader } from "@/components/shared/page-header";
import { SupplierForm } from "@/features/suppliers/components/supplier-form";
import { getSupplier } from "@/features/suppliers/queries";
import { requirePermission } from "@/lib/auth/session";

export default async function EditSupplierPage({ params }: { params: Promise<{ id: string }> }) {
  const actor = await requirePermission("suppliers.manage");
  const { id } = await params;
  const supplier = await getSupplier(actor, id);
  if (!supplier) notFound();
  return <>
    <PageHeader eyebrow="Purchasing / Suppliers" title="Edit supplier" description={`Update the contact record for ${supplier.name}.`} action={<Link href={`/suppliers/${supplier.id}`} className="button button-secondary"><ArrowLeft size={15} />Supplier details</Link>} />
    <SupplierForm initial={{ id: supplier.id, name: supplier.name, contactPerson: supplier.contactPerson ?? "", phone: supplier.phone ?? "", email: supplier.email ?? "", address: supplier.address ?? "", note: supplier.note ?? "", status: supplier.status }} />
  </>;
}
