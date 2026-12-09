import { notFound } from "next/navigation";
import { PageHeader } from "@/components/shared/page-header";
import { ProductForm } from "@/features/catalog/components/product-form";
import { getProductDetailData } from "@/features/catalog/queries";
import { requirePermission } from "@/lib/auth/session";

export default async function ProductDetailPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const actor = await requirePermission("products.view");
  const [{ id }, query] = await Promise.all([params, searchParams]);
  const result = await getProductDetailData(id, actor);
  if (!result.product) notFound();
  const product = result.product;
  const canEdit = actor.isAdministrator || actor.permissions.has("products.edit");
  const canViewCosts = actor.isAdministrator || actor.permissions.has("costs.view");
  const archived = product.status === "ARCHIVED";
  const categoryLabel = result.formOptions.categories.find((category) => category.id === product.categoryId)?.label ?? "Uncategorised";
  const brandLabel = result.formOptions.brands.find((brand) => brand.id === product.brandId)?.name;
  const initial = {
    title: product.title, slug: product.slug, baseSku: product.baseSku, categoryId: product.categoryId ?? "", brandId: product.brandId ?? "",
    description: product.description ?? "", sellingPrice: product.sellingPrice, discountPrice: product.discountPrice,
    currentCost: canViewCosts ? product.currentCost : "", primaryImageUrl: product.primaryImageUrl ?? "",
    status: product.status === "INACTIVE" ? "INACTIVE" as const : "ACTIVE" as const,
    seoTitle: product.seoTitle ?? "", seoDescription: product.seoDescription ?? "", version: product.version,
    attributeIds: product.attributeIds,
    images: product.images,
    variants: product.variants.filter((variant) => !variant.archivedAt).map((variant) => ({
      id: variant.id, version: variant.version, sku: variant.sku, label: variant.label,
      attributeValueIds: variant.attributeValueIds, sellingPrice: variant.sellingPrice, discountPrice: variant.discountPrice,
      costMode: canViewCosts ? variant.costMode : "INHERIT", currentCost: canViewCosts ? variant.currentCost : "", imageUrl: variant.imageUrl ?? "",
      status: variant.status === "ACTIVE" ? "ACTIVE" as const : "INACTIVE" as const,
    })),
  };
  return <>
    <PageHeader eyebrow={`Catalog / Products${archived ? " / Archived" : ""}`} title={product.title} description={`${product.baseSku} · ${categoryLabel}${brandLabel ? ` · ${brandLabel}` : ""}`} />
    <ProductForm
      key={`${product.id}-${product.version}`}
      mode="edit"
      productId={product.id}
      initial={initial}
      {...result.formOptions}
      canViewCosts={canViewCosts}
      canManageCatalog={actor.isAdministrator || actor.permissions.has("catalog_settings.manage")}
      canRestore={actor.isAdministrator || actor.permissions.has("products.restore")}
      readOnly={!canEdit || archived}
      archived={archived}
      initialNotice={typeof query.created === "string" ? "Product created." : typeof query.updated === "string" ? "Product updated." : typeof query.restored === "string" ? "Product restored as Inactive." : undefined}
      detail={{ activity: result.activity, variants: product.variants, canViewInventory: result.canViewInventory }}
    />
  </>;
}
