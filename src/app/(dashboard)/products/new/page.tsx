import { PageHeader } from "@/components/shared/page-header";
import { ProductForm } from "@/features/catalog/components/product-form";
import { getProductFormOptions } from "@/features/catalog/queries";
import { requirePermission } from "@/lib/auth/session";

export default async function NewProductPage() {
  const actor = await requirePermission("products.create");
  const options = await getProductFormOptions();
  return <><PageHeader eyebrow="Catalog / Products" title="Add product" description="Create a product and its initial Default variant." /><ProductForm mode="create" {...options} canViewCosts={actor.isAdministrator || actor.permissions.has("costs.view")} /></>;
}
