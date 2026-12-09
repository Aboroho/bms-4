import { notFound } from "next/navigation";
import { PageHeader } from "@/components/shared/page-header";
import { ProductForm } from "@/features/catalog/components/product-form";
import { getProductFormOptions } from "@/features/catalog/queries";
import { prisma } from "@/lib/db";
import { requirePermission } from "@/lib/auth/session";

export default async function EditProductPage({ params }: { params: Promise<{ id: string }> }) {
  const actor = await requirePermission("products.view");
  const { id } = await params;
  const showCosts = actor.isAdministrator || actor.permissions.has("costs.view");
  const [product, options] = await Promise.all([
    prisma.product.findUnique({ where: { id }, select: { id: true, title: true, slug: true, baseSku: true, categoryId: true, brandId: true, description: true, sellingPrice: true, discountPrice: true, currentCost: showCosts, primaryImageUrl: true, status: true, version: true } }),
    getProductFormOptions(),
  ]);
  if (!product) notFound();
  if (!actor.isAdministrator && !actor.permissions.has("products.edit")) {
    return <><PageHeader eyebrow="Catalog / Products" title={product.title} description="Product details are read-only for your role." /><div className="card p-5 text-[12px] text-slate-500">You have view access to this product but do not have permission to edit it.</div></>;
  }
  const formValues = {
    title: product.title, slug: product.slug, baseSku: product.baseSku, categoryId: product.categoryId ?? "", brandId: product.brandId ?? "", description: product.description ?? "",
    sellingPrice: product.sellingPrice.toString(), discountPrice: product.discountPrice?.toString() ?? "", currentCost: product.currentCost?.toString() ?? "",
    primaryImageUrl: product.primaryImageUrl ?? "", status: product.status === "ARCHIVED" ? "INACTIVE" as const : product.status, version: product.version,
  };
  return <><PageHeader eyebrow="Catalog / Products" title={product.title} description="Edit product details, pricing and inherited current cost." /><ProductForm mode="edit" productId={product.id} initial={formValues} {...options} canViewCosts={showCosts} /></>;
}
