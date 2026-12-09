import Link from "next/link";
import { Plus } from "lucide-react";
import { PageHeader } from "@/components/shared/page-header";
import { ProductList } from "@/features/catalog/components/product-list";
import { getCatalogFilters, getProducts } from "@/features/catalog/queries";
import { requirePermission } from "@/lib/auth/session";

function textParam(value: string | string[] | undefined) {
  return typeof value === "string" ? value : "";
}

function idParam(value: string | string[] | undefined) {
  const id = textParam(value).trim();
  return id.length <= 191 ? id : "";
}

export default async function ProductsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const actor = await requirePermission("products.view");
  const params = await searchParams;
  const query = textParam(params.q).slice(0, 120);
  const requestedStatus = textParam(params.status).toUpperCase();
  const status = ["ALL", "ACTIVE", "INACTIVE", "ARCHIVED"].includes(requestedStatus) ? requestedStatus : "ALL";
  const categoryId = idParam(params.category);
  const brandId = idParam(params.brand);
  const minPrice = textParam(params.min);
  const maxPrice = textParam(params.max);
  const discount = ["YES", "NO"].includes(textParam(params.discount).toUpperCase()) ? textParam(params.discount).toUpperCase() : "";
  const requestedPage = Number(textParam(params.page));
  const page = Number.isSafeInteger(requestedPage) && requestedPage > 0 ? Math.min(requestedPage, 100000) : 1;
  const [data, filters] = await Promise.all([
    getProducts(actor, { query, status, categoryId, brandId, minPrice, maxPrice, discount: discount as "YES" | "NO" | "", page }),
    getCatalogFilters(),
  ]);
  const can = (permission: string) => actor.isAdministrator || actor.permissions.has(permission);
  const canCreate = can("products.create");
  const canEdit = can("products.edit");
  const canViewCosts = can("costs.view");
  return <>
    <PageHeader
      eyebrow="Catalog"
      title="Products"
      description="Browse the catalog, manage variant pricing, and keep product lifecycle status in sync with operations."
      action={canCreate ? <Link href="/products/new" className="button button-primary"><Plus size={16} />Add Product</Link> : undefined}
    />
    <ProductList
      data={data}
      filters={filters}
      query={query}
      status={status}
      categoryId={categoryId}
      brandId={brandId}
      minPrice={minPrice}
      maxPrice={maxPrice}
      discount={discount}
      canCreate={canCreate}
      canEdit={canEdit}
      canArchive={can("products.archive")}
      canRestore={can("products.restore")}
      canDelete={can("products.delete")}
      canViewCosts={canViewCosts}
      canViewInventory={can("inventory.view")}
    />
  </>;
}
