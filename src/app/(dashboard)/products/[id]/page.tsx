import type { Metadata } from 'next';
import Link from 'next/link';
import { Package, Pencil, SlidersHorizontal, Star, Tag, TrendingDown } from 'lucide-react';

import { PageHeader } from '@/components/shared/page-header';
import { StatusBadge } from '@/components/shared/status-badge';
import { CopyButton } from '@/components/shared/copy-button';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { EmptyState } from '@/components/ui/empty-state';
import { ProductDeletionBlockedNote } from '@/features/catalogue/ui/components/product-delete-action';
import { ProductDetailActions, QuickActionMenuItem } from '@/features/catalogue/ui/components/product-detail-actions';
import { ProductDetailTabs } from '@/features/catalogue/ui/components/product-detail-tabs';
import { ProductOverviewLayout } from '@/features/catalogue/ui/components/product-overview';
import { RichContent } from '@/features/catalogue/ui/components/rich-content';
import { SizeGuideChart } from '@/features/catalogue/ui/components/size-guide-chart';
import { ProductInventoryPanel } from '@/features/catalogue/ui/components/product-inventory-panel';
import { VariantTable, type VariantRow } from '@/features/catalogue/ui/components/variant-table';
import { ProductReviewsPanel } from '@/features/catalogue/ui/components/product-reviews-panel';
import {
  AttributePriorityDialog,
  ClassificationDialog,
  ProductPricingDialog,
  StockPolicyDialog,
} from '@/features/catalogue/ui/components/quick-edit-dialogs';
import {
  getCatalogueOptions,
  getProductDeletionCheck,
  getProductOverviewData,
  getProductTitle,
  loadProductDetailPage,
} from '@/features/catalogue/server';
import { getProductInventoryView } from '@/features/stock/server';
import { getProductReviewsAcrossSites } from '@/features/ecommerce/server';
import { resolveEffectiveSizeGuide } from '@/features/catalogue/domain/size-guide';
import { BUCKET_LABELS } from '@/features/inventory/shared';
import { attributeImageMap, resolveStockItemImage } from '@/features/catalogue/shared';
import { resolveEffectivePricing } from '@/features/catalogue/domain/pricing';
import { effectiveLowStockThreshold } from '@/features/catalogue/domain/stock-policy';
import { canEditCosts } from '@/features/catalogue/domain/policies/cost-visibility.policy';
import { formatMoney } from '@/lib/money';
import { formatDateTime } from '@/lib/dates';
import { can, canAny } from '@/lib/auth/authorize';

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const { id } = await params;
  const title = await getProductTitle(id);
  return { title: title ?? 'Product' };
}

/**
 * Product Detail.
 *
 * The **Overview** tab is now a proper ecommerce single-product page: gallery,
 * title, base SKU, effective price and discount, attribute selection resolving
 * to a real variant, quantity and Add to Cart, followed by descriptions,
 * specifications, category attributes, dimensions and weight, warranty and the
 * actual size-guide chart. The former "Content & media" tab is merged into it,
 * and no description is rendered twice.
 *
 * The remaining tabs stay separate and unchanged in purpose: Variants &
 * pricing, Inventory, Ecommerce, Reviews and Activity. Site-specific ecommerce
 * information and customer reviews are NOT mixed into the core product
 * information — they keep their own tabs and their own permissions.
 *
 * The Inventory tab renders `StockItemRow`, the same component the Stock page
 * uses, over the Stock feature's own product-scoped read model — so both
 * surfaces show identical figures for the same stock item and permission
 * scope. Stock ledger history stays in Activity.
 */
export default async function ProductDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { id } = await params;
  const query = await searchParams;
  const variantParam = (Array.isArray(query.variant) ? query.variant[0] : query.variant) ?? '';
  const { user, showCosts, canViewMovements, product, scopedBalances, movements } = await loadProductDetailPage(id);
  const options = await getCatalogueOptions();
  const attributeImages = attributeImageMap(product.attributes);
  const mayEditCosts = canEditCosts(user);

  // Reviews are strictly site-scoped; loading them requires ecommerce.view and
  // the query enforces that server-side as well.
  const canViewReviews = user.isSuperAdmin || can(user, 'ecommerce.view');
  const productReviews = canViewReviews ? await getProductReviewsAcrossSites(user, product.id) : null;

  const effectiveSizeGuide = resolveEffectiveSizeGuide({
    productOverride: product.sizeGuideOverride ?? null,
    categoryGuide: product.category.sizeGuide ? { ...product.category.sizeGuide, categoryName: product.category.name } : null,
  });

  const canEdit =
    user.isSuperAdmin || canAny(user, 'products.content.edit', 'products.pricing.edit', 'products.media.manage', 'products.stock_policy.manage');
  const canEditPricing = user.isSuperAdmin || can(user, 'products.pricing.edit');
  const canEditStockPolicy = user.isSuperAdmin || can(user, 'products.stock_policy.manage');
  const canArchive = user.isSuperAdmin || can(user, 'products.archive');
  const canRestore = user.isSuperAdmin || can(user, 'products.restore');
  const canDelete = user.isSuperAdmin || can(user, 'products.delete');

  // `?variant=<stockItemId>` preserves variant context when arriving from a
  // stock row: the Overview preselects it, and the Variants and Inventory tabs
  // open with that stock item highlighted.
  const focusedStockItemId = product.stockItems.some((item) => item.id === variantParam) ? variantParam : null;

  const [overviewData, stockVisibility, deletionCheck] = await Promise.all([
    getProductOverviewData(user, product.id),
    /*
     * The Inventory tab's own read model, authorised by `inventory.view` in each
     * store. It deliberately does NOT reuse the Stock page's product read: that
     * one derives its store set from `orders.create` and `inventory.stock.view`,
     * which is why a user holding Inventory view was told there was no store to
     * view here.
     */
    getProductInventoryView(user, product.id),
    // Only asked for someone who could actually delete: no one else needs the
    // association counts, and the Delete control is not rendered without the
    // permission anyway.
    canDelete ? getProductDeletionCheck(user, product.id) : Promise.resolve(null),
  ]);

  const stockFor = (stockItemId: string) =>
    scopedBalances.filter((balance) => balance.stockItemId === stockItemId).reduce((sum, balance) => sum + balance.onHand, 0);

  const variants: VariantRow[] = product.variants.map((variant) => {
    const stockItem = product.stockItems.find((item) => item.variantId === variant.id) ?? null;
    const pricing = resolveEffectivePricing(product, variant);
    const imageUrl = stockItem
      ? resolveStockItemImage({
          stockItemImage: stockItem.imageUrl,
          variant: { imageUrl: variant.imageUrl, attributeValueIds: variant.attributes.map((attribute) => attribute.attributeValueId) },
          attributeImages,
          productImage: product.primaryImage,
        })
      : variant.imageUrl ?? product.primaryImage;
    return {
      id: variant.id,
      stockItemId: stockItem?.id ?? null,
      label: variant.label,
      sku: variant.sku,
      barcode: variant.barcode ?? stockItem?.barcode ?? null,
      listPrice: pricing.listPrice.toString(),
      sellingPrice: variant.sellingPrice?.toString() ?? '',
      discountPrice: variant.discountPrice?.toString() ?? null,
      discountDisabled: variant.discountDisabled,
      effectiveSelling: pricing.sellingPrice.toString(),
      effectiveDiscount: pricing.discountPrice?.toString() ?? null,
      cost: stockItem?.currentCost?.toString() ?? null,
      stock: stockItem ? stockFor(stockItem.id) : 0,
      imageUrl,
      isActive: variant.isActive,
    };
  });

  const regularStockItem = product.stockItems.find((item) => item.variantId === null) ?? null;
  const productThreshold = effectiveLowStockThreshold(null, product.lowStockThreshold);

  /** Current unit cost per stock item, redacted unless the viewer holds costs.view. */
  const costByStockItemId: Record<string, string | null> = Object.fromEntries(
    product.stockItems.map((item) => [item.id, showCosts ? (item.currentCost?.toString() ?? null) : null]),
  );

  const overview = overviewData ? (
    <ProductOverviewLayout
      product={overviewData.product}
      axes={overviewData.axes}
      variants={overviewData.variants}
      galleryImages={overviewData.galleryImages}
      focusedStockItemId={focusedStockItemId}
      badges={
        <>
          <span className="font-mono text-xs text-muted-foreground">{product.baseSku}</span>
          <Badge variant="outline">{product.productType === 'REGULAR' ? 'Regular' : 'Variant'}</Badge>
          <StatusBadge status={product.status} />
          {product.isFeatured ? (
            <Badge variant="warning">
              <Star className="size-3" /> Featured
            </Badge>
          ) : null}
        </>
      }
      summary={
        product.shortDescriptionHtml || product.shortDescription ? (
          <RichContent html={product.shortDescriptionHtml} text={product.shortDescription} />
        ) : null
      }
    >
      {/*
        Core product information only. Site-specific ecommerce publication and
        customer reviews deliberately stay in their own tabs — they are not part
        of the product itself.
      */}
      {product.descriptionHtml || product.description ? (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Description</CardTitle>
          </CardHeader>
          <CardContent>
            {/* Rendered once. The former "Content & media" tab repeated it. */}
            <RichContent html={product.descriptionHtml} text={product.description} className="text-muted-foreground" />
          </CardContent>
        </Card>
      ) : null}

      {product.specifications.length > 0 ? (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Specifications</CardTitle>
          </CardHeader>
          <CardContent>
            <dl className="grid gap-x-4 gap-y-2 sm:grid-cols-2">
              {product.specifications.map((specification) => (
                <div key={specification.id} className="flex min-w-0 justify-between gap-3 border-b pb-1.5 last:border-0">
                  <dt className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{specification.label}</dt>
                  <dd className="break-words text-right text-sm">{specification.value}</dd>
                </div>
              ))}
            </dl>
          </CardContent>
        </Card>
      ) : null}

      {product.categoryAttributes.length > 0 ? (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Product details</CardTitle>
          </CardHeader>
          <CardContent>
            {/* Material and the other configured category attributes. */}
            <dl className="grid gap-x-4 gap-y-2 sm:grid-cols-2">
              {product.categoryAttributes.map((attribute) => (
                <div key={attribute.categoryAttributeId} className="flex min-w-0 justify-between gap-3 border-b pb-1.5 last:border-0">
                  <dt className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{attribute.categoryAttribute.name}</dt>
                  <dd className="break-words text-right text-sm">{attribute.value}</dd>
                </div>
              ))}
            </dl>
          </CardContent>
        </Card>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Additional information</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          <DetailField label="Category" value={product.category.name} />
          <DetailField label="Brand" value={product.brand?.name ?? '—'} />
          <DetailField
            label="Dimensions (L × W × H)"
            value={
              product.productLengthMm === null && product.productWidthMm === null && product.productHeightMm === null
                ? '—'
                : `${product.productLengthMm ?? '—'} × ${product.productWidthMm ?? '—'} × ${product.productHeightMm ?? '—'} mm`
            }
          />
          <DetailField label="Weight" value={product.weightGrams === null ? '—' : `${product.weightGrams} g`} />
          <DetailField label="Capacity" value={product.capacityMl === null ? '—' : `${product.capacityMl} ml`} />
          <DetailField label="Strap drop / handle height" value={product.strapDropMm === null ? '—' : `${product.strapDropMm} mm`} />
          <DetailField label="Country of origin" value={product.countryOfOrigin ?? '—'} />
          <DetailField label="Low-stock threshold" value={productThreshold === null ? 'No warning' : `${productThreshold} units`} />
          <DetailField label="Updated" value={formatDateTime(product.updatedAt)} />
        </CardContent>
      </Card>

      {product.warrantyMonths !== null || product.warrantyDetails ? (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Warranty</CardTitle>
          </CardHeader>
          <CardContent className="space-y-1">
            <p className="text-sm font-medium">
              {product.warrantyMonths !== null ? `${product.warrantyMonths} month${product.warrantyMonths === 1 ? '' : 's'}` : 'Warranty details'}
            </p>
            {product.warrantyDetails ? <p className="whitespace-pre-line text-sm text-muted-foreground">{product.warrantyDetails}</p> : null}
          </CardContent>
        </Card>
      ) : null}

      {effectiveSizeGuide ? (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Size guide</CardTitle>
          </CardHeader>
          <CardContent>
            {/* The real chart, resolved product-override-first with the category
                guide as fallback — never just the guide's title. */}
            <SizeGuideChart guide={effectiveSizeGuide} categoryName={product.category.name} />
          </CardContent>
        </Card>
      ) : null}

      {product.tags.length > 0 ? (
        <div className="flex flex-wrap gap-1.5">
          {product.tags.map((tag) => (
            <Badge key={tag.id} variant="outline">
              {tag.label}
            </Badge>
          ))}
        </div>
      ) : null}

      {product.attributes.length > 0 ? (
        <Card>
          <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
            <CardTitle className="text-base">Attribute images</CardTitle>
            {canEdit ? (
              <AttributePriorityDialog
                productId={product.id}
                attributes={product.attributes.map((row) => ({
                  attributeId: row.attributeId,
                  name: row.attribute.name,
                  imagePriority: row.imagePriority,
                  supportsImages: row.attribute.supportsImages,
                  hasImages: row.values.some((value) => Boolean(value.imageUrl)),
                }))}
              />
            ) : null}
          </CardHeader>
          <CardContent className="space-y-3">
            <p className="text-xs text-muted-foreground">
              A variant without its own photo uses the first attribute value below that has one, in this product’s priority
              order — never the global attribute order used in settings.
            </p>
            {[...product.attributes]
              .sort((left, right) => left.imagePriority - right.imagePriority || left.attributeId.localeCompare(right.attributeId))
              .map((row) => (
                <div key={row.attributeId} className="rounded-lg border p-2.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="text-sm font-medium">{row.attribute.name}</p>
                    <Badge variant={row.attribute.supportsImages ? 'outline' : 'muted'}>
                      {row.attribute.supportsImages ? `Priority ${row.imagePriority + 1}` : 'No photos'}
                    </Badge>
                  </div>
                  <div className="mt-1.5 flex flex-wrap gap-1.5">
                    {row.values.map((value) => (
                      <span key={value.attributeValueId} className="inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs">
                        {value.attributeValue.value}
                        {value.imageUrl ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img src={value.imageUrl} alt="" className="size-5 rounded-full border object-cover" />
                        ) : (
                          <span className="text-muted-foreground">no photo</span>
                        )}
                      </span>
                    ))}
                  </div>
                </div>
              ))}
          </CardContent>
        </Card>
      ) : null}

      {canDelete && deletionCheck && deletionCheck.blockers.length > 0 ? (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Deletion</CardTitle>
          </CardHeader>
          <CardContent>
            <ProductDeletionBlockedNote productTitle={product.title} blockers={deletionCheck.blockers} />
          </CardContent>
        </Card>
      ) : null}
    </ProductOverviewLayout>
  ) : (
    <EmptyState icon={Package} title="Product unavailable" description="This product could not be loaded." />
  );

  const variantsTab = (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Variants &amp; pricing</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        <p className="text-xs text-muted-foreground">
          A variant that leaves a price empty inherits the product price. A discount is inherited too, unless the variant says “no discount”. Changing
          the base price updates every inheriting sellable item in the same transaction.
        </p>
        {variants.length > 0 ? (
          <VariantTable
            productId={product.id}
            variants={variants}
            showCosts={showCosts}
            canEdit={canEdit}
            canEditCosts={mayEditCosts}
            focusStockItemId={focusedStockItemId}
          />
        ) : (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-card p-4">
            <div>
              <p className="text-sm font-medium">This regular product is sold as one item.</p>
              <p className="text-xs text-muted-foreground">
                SKU {regularStockItem?.sku ?? product.baseSku} · cost {showCosts ? formatMoney(regularStockItem?.currentCost ?? null) : 'hidden'}
              </p>
            </div>
            {mayEditCosts && regularStockItem ? (
              <Button asChild size="sm" variant="outline">
                <Link href={`/products/${product.id}/edit`}>
                  <Pencil className="size-3.5" /> Set cost in the product form
                </Link>
              </Button>
            ) : null}
          </div>
        )}
      </CardContent>
    </Card>
  );

  const inventoryTab = stockVisibility ? (
    <ProductInventoryPanel
      stock={stockVisibility}
      focusedStockItemId={focusedStockItemId}
      showCosts={showCosts}
      costByStockItemId={costByStockItemId}
    />
  ) : (
    <EmptyState icon={Package} title="Inventory unavailable" description="This product's stock could not be loaded." />
  );

  const ecommerceTab = (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Ecommerce contract</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <p className="text-xs text-muted-foreground">
          This is what the public Ecommerce API publishes for this product. Costs, suppliers, store balances and internal users are never included.
        </p>
        <div className="grid gap-4 sm:grid-cols-2">
          <DetailField label="Slug" value={product.slug} />
          <DetailField label="Featured" value={product.isFeatured ? 'Yes' : 'No'} />
          <DetailField label="Short description" value={product.shortDescription ? 'Provided' : 'Missing'} />
          <DetailField label="Gallery images" value={String(product.images.length)} />
          <DetailField label="SEO title" value={product.seoTitle ? 'Provided' : 'Missing'} />
          <DetailField label="Social image" value={product.socialImage ? 'Provided' : 'Missing'} />
        </div>
        {variants.length > 0 ? (
          <div className="overflow-x-auto rounded-lg border">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Variant</TableHead>
                  <TableHead>Attributes</TableHead>
                  <TableHead className="text-right">Price</TableHead>
                  <TableHead className="text-right">Was</TableHead>
                  <TableHead className="text-right">Available</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {product.variants.map((variant, index) => (
                  <TableRow key={variant.id}>
                    <TableCell className="text-sm">{variant.label}</TableCell>
                    <TableCell className="text-xs text-muted-foreground">
                      {variant.attributes
                        .map(
                          (attribute) =>
                            product.attributes
                              .find((row) => row.attributeId === attribute.attributeId)
                              ?.values.find((value) => value.attributeValueId === attribute.attributeValueId)?.attributeValue.value ?? '',
                        )
                        .filter(Boolean)
                        .join(' / ') || '—'}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {variants[index]?.effectiveDiscount
                        ? formatMoney(variants[index].effectiveDiscount)
                        : formatMoney(variants[index]?.effectiveSelling ?? null)}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {variants[index]?.effectiveDiscount ? formatMoney(variants[index]?.effectiveSelling ?? null) : '—'}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{variants[index]?.stock ?? 0}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        ) : (
          <p className="text-xs text-muted-foreground">
            This regular product publishes as one variant using SKU {regularStockItem?.sku ?? product.baseSku}.
          </p>
        )}
      </CardContent>
    </Card>
  );

  const activityTab = canViewMovements ? (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Stock ledger</CardTitle>
      </CardHeader>
      <CardContent>
        {movements.length === 0 ? (
          <EmptyState icon={Package} title="No stock movements" description="Every stock change is recorded here with a running balance." />
        ) : (
          <div className="overflow-x-auto rounded-xl border bg-card">
            <Table>
              <TableHeader>
                <TableRow className="bg-muted/40 hover:bg-muted/40">
                  <TableHead>When</TableHead>
                  <TableHead>Type</TableHead>
                  <TableHead>SKU</TableHead>
                  <TableHead>Store</TableHead>
                  <TableHead>Bucket</TableHead>
                  <TableHead className="text-right">Qty</TableHead>
                  <TableHead>Reference</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {movements.map((movement) => (
                  <TableRow key={movement.id}>
                    <TableCell className="whitespace-nowrap text-xs text-muted-foreground">{formatDateTime(movement.createdAt)}</TableCell>
                    <TableCell className="text-xs">{movement.movementType.replaceAll('_', ' ')}</TableCell>
                    <TableCell className="font-mono text-xs">{movement.stockItem.sku}</TableCell>
                    <TableCell className="text-xs">{movement.sourceStore?.name ?? movement.destinationStore?.name ?? '—'}</TableCell>
                    <TableCell className="text-xs">
                      {bucketLabel(movement.sourceBucket)} → {bucketLabel(movement.destinationBucket)}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{movement.quantity}</TableCell>
                    <TableCell className="max-w-[220px] break-words text-xs text-muted-foreground">
                      {movement.referenceNumber ?? movement.reason ?? '—'}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
        <p className="mt-3 text-xs text-muted-foreground">
          Cost and price edits are recorded in the activity log, not here — they never move stock.
        </p>
      </CardContent>
    </Card>
  ) : (
    <EmptyState icon={Package} title="Ledger not available" description="You do not have permission to view stock movements." />
  );

  return (
    <div className="space-y-5">
      <PageHeader
        title={product.title}
        description={
          <span className="flex flex-wrap items-center gap-2">
            <span className="font-mono text-xs">{product.baseSku}</span>
            <Badge variant="outline">{product.productType === 'REGULAR' ? 'Regular' : 'Variant'}</Badge>
            <StatusBadge status={product.status} />
            {product.isFeatured ? (
              <Badge variant="warning">
                <Star className="size-3" /> Featured
              </Badge>
            ) : null}
            {product.slug !== product.baseSku ? (
              <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
                /{product.slug} <CopyButton value={product.slug} label="Slug" />
              </span>
            ) : null}
          </span>
        }
        breadcrumbs={[{ label: 'Products', href: '/products' }, { label: product.title }]}
        actions={
          /*
           * One three-dot menu holds every action for this product. The page used
           * to offer two separate Edit buttons — one here, one below Add to
           * Cart — plus Archive and Restore as standalone buttons, so the same
           * action appeared twice and comparable actions looked unrelated. Each
           * entry keeps the permission it already had; the server re-checks all
           * of them, and the delete command re-counts its blockers inside its own
           * transaction.
           */
          <ProductDetailActions
            productId={product.id}
            productTitle={product.title}
            status={product.status}
            canEdit={canEdit}
            canEditPricing={canEditPricing}
            canEditStockPolicy={canEditStockPolicy}
            canArchive={canArchive}
            canRestore={canRestore}
            canDelete={Boolean(canDelete && deletionCheck && deletionCheck.permitted && deletionCheck.eligible)}
            deleteBlockers={(deletionCheck?.blockers ?? []).map((blocker) => blocker.label)}
            classification={
              <ClassificationDialog
                productId={product.id}
                categoryId={product.category.id}
                brandId={product.brand?.id ?? null}
                isFeatured={product.isFeatured}
                categories={options.categories.map((category) => ({ id: category.id, name: category.name }))}
                brands={options.brands.map((brand) => ({ id: brand.id, name: brand.name }))}
                trigger={(openDialog) => (
                  <QuickActionMenuItem icon={<Tag className="size-4" />} label="Classification" openDialog={openDialog} />
                )}
              />
            }
            pricing={
              <ProductPricingDialog
                productId={product.id}
                sellingPrice={product.sellingPrice.toString()}
                discountPrice={product.discountPrice?.toString() ?? null}
                variantCount={product.variants.length}
                trigger={(openDialog) => (
                  <QuickActionMenuItem icon={<TrendingDown className="size-4" />} label="Pricing" openDialog={openDialog} />
                )}
              />
            }
            stockPolicy={
              <StockPolicyDialog
                productId={product.id}
                lowStockThreshold={product.lowStockThreshold?.toString() ?? ''}
                trigger={(openDialog) => (
                  <QuickActionMenuItem icon={<SlidersHorizontal className="size-4" />} label="Stock policy" openDialog={openDialog} />
                )}
              />
            }
          />
        }
      />

      {/*
        Overview and the former Content & media tab are now one Overview tab.
        The rest stay distinct: Variants & pricing, Inventory, Ecommerce,
        Reviews and Activity.
      */}
      <ProductDetailTabs
        defaultTab={focusedStockItemId ? 'inventory' : undefined}
        tabs={[
          { id: 'overview', label: 'Overview', content: overview },
          { id: 'variants', label: `Variants & pricing (${Math.max(variants.length, 1)})`, content: variantsTab },
          { id: 'inventory', label: 'Inventory', content: inventoryTab },
          { id: 'ecommerce', label: 'Ecommerce', content: ecommerceTab },
          ...(productReviews
            ? [
                {
                  id: 'reviews',
                  label: `Reviews (${productReviews.sites.length} site${productReviews.sites.length === 1 ? '' : 's'})`,
                  content: <ProductReviewsPanel data={productReviews} />,
                },
              ]
            : []),
          { id: 'activity', label: 'Activity', content: activityTab },
        ]}
      />
    </div>
  );
}

function DetailField({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0 space-y-1">
      <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{label}</p>
      <p className="break-words text-sm">{value}</p>
    </div>
  );
}

function bucketLabel(bucket: string | null): string {
  return bucket ? BUCKET_LABELS[bucket as keyof typeof BUCKET_LABELS] ?? bucket.replaceAll('_', ' ') : '—';
}
