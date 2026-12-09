import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { PageHeader } from "@/components/shared/page-header";
import { CustomerForm } from "@/features/customers/components/customer-form";
import { getCustomer } from "@/features/customers/queries";
import { getStoreContext } from "@/lib/stores/context";
import { requirePermission } from "@/lib/auth/session";

export default async function EditCustomerPage({ params }: { params: Promise<{ id: string }> }) {
  const actor = await requirePermission("customers.edit");
  const [{ id }, store] = await Promise.all([params, getStoreContext(actor)]);
  const customer = await getCustomer(actor, id, store.selectedStoreId);
  if (!customer) notFound();
  const address = customer.addresses.find((item) => item.isDefault) ?? customer.addresses[0];
  return <>
    <PageHeader eyebrow="People / Customers" title="Edit customer" description={`Update the contact profile for ${customer.name}. Orders keep their original customer snapshots.`} action={<Link href={`/customers/${customer.id}`} className="button button-secondary"><ArrowLeft size={15} />Customer details</Link>} />
    <CustomerForm stores={[]} defaultStoreId="" initial={{
      id: customer.id,
      version: customer.version,
      name: customer.name,
      phone: customer.phone ?? "",
      alternatePhone: customer.alternatePhone ?? "",
      note: customer.note ?? "",
      addressLabel: address?.label ?? "",
      addressLine: address?.addressLine ?? "",
      district: address?.district ?? "",
      area: address?.area ?? "",
    }} />
  </>;
}
