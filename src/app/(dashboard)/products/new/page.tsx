import { PageHeader } from "@/components/shared/page-header";
import { ProductForm } from "@/features/catalog/components/product-form";
import { getProductFormOptions } from "@/features/catalog/queries";
import { requirePermission } from "@/lib/auth/session";

export default async function NewProductPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const actor = await requirePermission("products.create");
  const [options, params] = await Promise.all([getProductFormOptions(), searchParams]);
  const created = typeof params.created === "string";
  return <>
    <PageHeader eyebrow="Catalog / Products" title="Add product" description="Create the product record, pricing, images and variant combinations together." />
    <ProductForm key={created ? params.created as string : "new"} mode="create" {...options} canViewCosts={actor.isAdministrator || actor.permissions.has("costs.view")} canViewProducts={actor.isAdministrator || actor.permissions.has("products.view")} canManageCatalog={actor.isAdministrator || actor.permissions.has("catalog_settings.manage")} initialNotice={created ? "Product created." : undefined} />
  </>;
}
