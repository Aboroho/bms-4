import type { Metadata } from 'next';
import Link from 'next/link';
import { Package, Pencil, Star } from 'lucide-react';
import { PageHeader } from '@/components/shared/page-header';
import { StatusBadge } from '@/components/shared/status-badge';
import { CopyButton } from '@/components/shared/copy-button';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { EmptyState } from '@/components/ui/empty-state';
import { ProductStatusActions } from '@/features/catalogue/ui/components//product-status-actions';
import { ProductDetailTabs } from '@/features/catalogue/ui/components//product-detail-tabs';
import { VariantTable, type VariantRow } from '@/features/catalogue/ui/components//variant-table';
import {
  AttributePriorityDialog,
  ClassificationDialog,
  ProductPricingDialog,
  StockPolicyDialog,
} from '@/features/catalogue/ui/components//quick-edit-dialogs';
import { getCatalogueOptions, getProductTitle, loadProductDetailPage } from '@/features/catalogue/server';
import { ProductReviewsPanel } from '@/features/catalogue/ui/components/product-reviews-panel';
import { getProductReviewsAcrossSites } from '@/features/ecommerce/server';
import { resolveEffectiveSizeGuide } from '@/features/catalogue/domain/size-guide';
import { BUCKET_LABELS } from '@/features/inventory/shared';
import { attributeImageMap, resolveStockItemImage } from '@/features/catalogue/shared';
import { resolveEffectivePricing } from '@/features/catalogue/domain/pricing';
import { effectiveLowStockThreshold } from '@/features/catalogue/domain/stock-policy';
import { canEditCosts } from '@/features/catalogue/domain/policies/cost-visibility.policy';
import { formatMoney } from '@/lib/money';
import { formatDateTime } from '@/lib/dates';
import { can } from '@/lib/auth/authorize';
import { canAny } from '@/lib/auth/authorize';

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const { id } = await params;
  const title = await getProductTitle(id);
  return { title: title ?? 'Product' };
}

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
  const { user, showCosts, canViewMovements, stockStores, product, balances, scopedBalances, movements, totalStock, estimatedValue } =
    await loadProductDetailPage(id);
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
  const canEdit = user.isSuperAdmin || canAny(user, 'products.content.edit', 'products.pricing.edit', 'products.media.manage', 'products.stock_policy.manage');

  // `?variant=<stockItemId>` preserves variant context when arriving from a
  // variant row: the Variants tab opens with that variant highlighted.
  const focusedStockItemId = product.stockItems.some((item) => item.id === variantParam) ? variantParam : null;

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

  const overview = (
    <>
      <Card>
        <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
          <CardTitle className="text-base">Overview</CardTitle>
          {canEdit ? (
            <div className="flex flex-wrap gap-2">
              <ClassificationDialog
                productId={product.id}
                categoryId={product.category.id}
                brandId={product.brand?.id ?? null}
                isFeatured={product.isFeatured}
                categories={options.categories.map((category) => ({ id: category.id, name: category.name }))}
                brands={options.brands.map((brand) => ({ id: brand.id, name: brand.name }))}
              />
              {showCosts || canEdit ? (
                <ProductPricingDialog
                  productId={product.id}
                  sellingPrice={product.sellingPrice.toString()}
                  discountPrice={product.discountPrice?.toString() ?? null}
                  variantCount={product.variants.length}
                />
              ) : null}
              <StockPolicyDialog
                productId={product.id}
                lowStockThreshold={product.lowStockThreshold?.toString() ?? ''}
              />
            </div>
          ) : null}
        </CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          <Field label="Category" value={product.category.name} />
          <Field label="Brand" value={product.brand?.name ?? '—'} />
          <Field label="Base price" value={formatMoney(product.sellingPrice)} />
          <Field label="Discount" value={product.discountPrice ? formatMoney(product.discountPrice) : 'None'} />
          <Field label="Low-stock threshold" value={productThreshold === null ? 'No warning' : `${productThreshold} units`} />
          <Field label="Stock on hand" value={`${totalStock} ${stockStores.length === 1 ? 'in this store' : 'across permitted stores'}`} />
          <Field label="Product weight" value={product.weightGrams === null ? '—' : `${product.weightGrams} g`} />
          <Field label="Updated" value={formatDateTime(product.updatedAt)} />
        </CardContent>
      </Card>

      {product.shortDescriptionHtml || product.shortDescription ? (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Summary</CardTitle>
          </CardHeader>
          <CardContent>
            {product.shortDescriptionHtml ? (
              // Server-rendered allowlist-sanitized HTML (rich-content domain);
              // the ONLY HTML ever rendered for the short description.
              <div className="prose-sm max-w-none space-y-2 text-sm text-muted-foreground [&_a]:text-primary [&_a]:underline [&_blockquote]:border-l-2 [&_blockquote]:pl-3 [&_h1]:text-lg [&_h1]:font-semibold [&_h2]:text-base [&_h2]:font-semibold [&_h3]:text-sm [&_h3]:font-semibold [&_img]:rounded-lg [&_ol]:list-decimal [&_ol]:pl-5 [&_ul]:list-disc [&_ul]:pl-5" dangerouslySetInnerHTML={{ __html: product.shortDescriptionHtml }} />
            ) : (
              <p className="whitespace-pre-line text-sm text-muted-foreground">{product.shortDescription}</p>
            )}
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
                <div key={specification.id} className="flex justify-between gap-3 border-b pb-1.5 last:border-0">
                  <dt className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{specification.label}</dt>
                  <dd className="text-right text-sm">{specification.value}</dd>
                </div>
              ))}
            </dl>
          </CardContent>
        </Card>
      ) : null}
    </>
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

  const inventoryTab = (
    <>
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Balances</CardTitle>
        </CardHeader>
        <CardContent>
          {stockStores.length === 0 ? (
            <EmptyState
              icon={Package}
              title="Stock balances are not visible"
              description="You need the View Stock Page permission in at least one store to read stock balances here."
            />
          ) : (
            <>
              <div className="space-y-2 md:hidden">
                {balances.map((balance) => (
                  <div
                    key={`${balance.stockItemId}-${balance.storeId}`}
                    className={`rounded-lg border bg-card p-3 ${balance.isBusinessWideTotal ? 'border-primary/30 bg-muted/30' : ''}`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="text-sm font-medium">{balance.storeName}</p>
                        <p className="font-mono text-xs text-muted-foreground">
                          {product.stockItems.find((item) => item.id === balance.stockItemId)?.sku}
                        </p>
                      </div>
                      {balance.isBusinessWideTotal ? <Badge variant="outline">Total</Badge> : null}
                    </div>
                    <dl className="mt-2 grid grid-cols-2 gap-x-2 gap-y-2 text-xs">
                      <StockBalanceFigure label="On hand" value={balance.onHand} />
                      <StockBalanceFigure label="Available" value={balance.available} />
                      <StockBalanceFigure label="Booked" value={balance.booked} />
                      <StockBalanceFigure label="Incoming" value={balance.incomingTransit} />
                      <StockBalanceFigure label="Outgoing" value={balance.outgoingTransit} />
                      <StockBalanceFigure label="Damaged" value={balance.damaged} />
                    </dl>
                  </div>
                ))}
              </div>
              <div className="hidden overflow-x-auto rounded-xl border bg-card md:block">
                <Table>
                  <TableHeader>
                    <TableRow className="bg-muted/40 hover:bg-muted/40">
                      <TableHead>Store</TableHead>
                      <TableHead>SKU</TableHead>
                      <TableHead className="text-right">On hand</TableHead>
                      <TableHead className="text-right">Booked</TableHead>
                      <TableHead className="text-right">Available</TableHead>
                      <TableHead className="text-right">Incoming</TableHead>
                      <TableHead className="text-right">Outgoing</TableHead>
                      <TableHead className="text-right">Damaged</TableHead>
                      <TableHead className="text-right">Lost</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {balances.map((balance) => (
                      <TableRow key={`${balance.stockItemId}-${balance.storeId}`} className={balance.isBusinessWideTotal ? 'bg-muted/30 font-semibold' : ''}>
                        <TableCell>{balance.storeName}</TableCell>
                        <TableCell className="font-mono text-xs">{product.stockItems.find((item) => item.id === balance.stockItemId)?.sku}</TableCell>
                        <TableCell className="text-right tabular-nums">{balance.onHand}</TableCell>
                        <TableCell className="text-right tabular-nums">{balance.booked}</TableCell>
                        <TableCell className="text-right tabular-nums">{balance.available}</TableCell>
                        <TableCell className="text-right tabular-nums">{balance.incomingTransit}</TableCell>
                        <TableCell className="text-right tabular-nums">{balance.outgoingTransit}</TableCell>
                        <TableCell className="text-right tabular-nums">{balance.damaged}</TableCell>
                        <TableCell className="text-right tabular-nums">{balance.lost}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            </>
          )}
        </CardContent>
      </Card>

      {showCosts ? (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Valuation snapshot</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2 text-sm">
            <div className="flex justify-between">
              <span className="text-muted-foreground">Units on hand</span>
              <span className="font-medium tabular-nums">{totalStock}</span>
            </div>
            <div className="flex justify-between border-t pt-2">
              <span className="text-muted-foreground">Estimated value</span>
              <span className="font-semibold tabular-nums">{formatMoney(estimatedValue)}</span>
            </div>
            <p className="text-xs text-muted-foreground">
              Current cost × on-hand units. Receipts keep the cost they were recorded at and no average costing is applied, so this is an estimate only.
            </p>
          </CardContent>
        </Card>
      ) : null}
    </>
  );

  const contentTab = (
    <>
      <Card>
        <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
          <CardTitle className="text-base">Descriptions &amp; SEO</CardTitle>
          {canEdit ? (
            <Button asChild size="sm" variant="outline">
              <Link href={`/products/${product.id}/edit`}>
                <Pencil className="size-3.5" /> Edit content
              </Link>
            </Button>
          ) : null}
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="space-y-1">
            <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Short description</p>
            {product.shortDescriptionHtml ? (
              // Same server-rendered sanitized HTML as the Summary card.
              <div className="prose-sm max-w-none space-y-2 text-sm [&_a]:text-primary [&_a]:underline [&_blockquote]:border-l-2 [&_blockquote]:pl-3 [&_h1]:text-lg [&_h1]:font-semibold [&_h2]:text-base [&_h2]:font-semibold [&_h3]:text-sm [&_h3]:font-semibold [&_img]:rounded-lg [&_ol]:list-decimal [&_ol]:pl-5 [&_ul]:list-disc [&_ul]:pl-5" dangerouslySetInnerHTML={{ __html: product.shortDescriptionHtml }} />
            ) : (
              <p className="whitespace-pre-line text-sm">{product.shortDescription ?? '—'}</p>
            )}
          </div>
          <div className="space-y-1">
            <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Description</p>
            {product.descriptionHtml ? (
              // Server-rendered allowlist-sanitized HTML (rich-content domain);
              // this is the ONLY HTML ever rendered for a description.
              <div className="prose-sm max-w-none space-y-2 text-sm text-muted-foreground [&_a]:text-primary [&_a]:underline [&_blockquote]:border-l-2 [&_blockquote]:pl-3 [&_h1]:text-lg [&_h1]:font-semibold [&_h2]:text-base [&_h2]:font-semibold [&_h3]:text-sm [&_h3]:font-semibold [&_img]:rounded-lg [&_ol]:list-decimal [&_ol]:pl-5 [&_ul]:list-disc [&_ul]:pl-5" dangerouslySetInnerHTML={{ __html: product.descriptionHtml }} />
            ) : (
              <p className="whitespace-pre-line text-sm text-muted-foreground">{product.description ?? '—'}</p>
            )}
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="SEO title" value={product.seoTitle ?? '—'} />
            <Field label="SEO description" value={product.seoDescription ?? '—'} />
            <Field label="Social title" value={product.socialTitle ?? '—'} />
            <Field label="Social description" value={product.socialDescription ?? '—'} />
          </div>
          {product.tags.length > 0 ? (
            <div className="flex flex-wrap gap-1">
              {product.tags.map((tag) => (
                <Badge key={tag.id} variant="outline">
                  {tag.label}
                </Badge>
              ))}
            </div>
          ) : null}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Additional information</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          {product.categoryAttributes.length > 0 ? (
            <dl className="grid gap-x-4 gap-y-2 sm:grid-cols-2">
              {product.categoryAttributes.map((attribute) => (
                <div key={attribute.categoryAttributeId} className="flex justify-between gap-3 border-b pb-1.5 last:border-0">
                  <dt className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{attribute.categoryAttribute.name}</dt>
                  <dd className="text-right text-sm">{attribute.value}</dd>
                </div>
              ))}
            </dl>
          ) : (
            <p className="text-xs text-muted-foreground">No category attributes set. Category attributes (Material, Closure, …) are reusable fields defined per category in the product form.</p>
          )}
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
            <Field
              label="Product dimensions (L×W×H)"
              value={
                product.productLengthMm === null && product.productWidthMm === null && product.productHeightMm === null
                  ? '—'
                  : `${product.productLengthMm ?? '—'} × ${product.productWidthMm ?? '—'} × ${product.productHeightMm ?? '—'} mm`
              }
            />
            <Field label="Capacity" value={product.capacityMl === null ? '—' : `${product.capacityMl} ml`} />
            <Field label="Strap drop / handle height" value={product.strapDropMm === null ? '—' : `${product.strapDropMm} mm`} />
            <Field label="Country of origin" value={product.countryOfOrigin ?? '—'} />
            <Field
              label="Warranty"
              value={
                product.warrantyMonths === null && !product.warrantyDetails
                  ? '—'
                  : `${product.warrantyMonths !== null ? `${product.warrantyMonths} month(s)` : 'No duration'}${product.warrantyDetails ? ` · ${product.warrantyDetails}` : ''}`
              }
            />
            <Field
              label="Size guide"
              value={effectiveSizeGuide ? `${effectiveSizeGuide.source === 'PRODUCT' ? 'Product override' : `Category guide (${product.category.name})`}${effectiveSizeGuide.title ? ` · ${effectiveSizeGuide.title}` : ''}` : 'None'}
            />
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Media</CardTitle>
        </CardHeader>
        <CardContent>
          {product.primaryImage ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={product.primaryImage} alt={product.title} className="aspect-square w-full max-w-48 rounded-lg border object-cover" />
          ) : (
            <div className="flex aspect-square w-full max-w-48 items-center justify-center rounded-lg border border-dashed text-muted-foreground">
              <Package className="size-8" aria-hidden />
            </div>
          )}
          {product.images.length > 0 ? (
            // @mobile-ok thumbnails are square and ~64px wide even on the narrowest phone
            <div className="mt-3 grid grid-cols-4 gap-1.5 sm:gap-2">
              {product.images.map((image) => (
                // eslint-disable-next-line @next/next/no-img-element
                <img key={image.id} src={image.url} alt={image.alt ?? ''} className="aspect-square rounded border object-cover" />
              ))}
            </div>
          ) : (
            <p className="mt-2 text-xs text-muted-foreground">No gallery images yet.</p>
          )}
        </CardContent>
      </Card>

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
              A variant without its own photo uses the first attribute value below that has one, in this product’s priority order — never the global
              attribute order used in settings.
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
    </>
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
          <Field label="Slug" value={product.slug} />
          <Field label="Featured" value={product.isFeatured ? 'Yes' : 'No'} />
          <Field label="Short description" value={product.shortDescription ? 'Provided' : 'Missing'} />
          <Field label="Gallery images" value={String(product.images.length)} />
          <Field label="SEO title" value={product.seoTitle ? 'Provided' : 'Missing'} />
          <Field label="Social image" value={product.socialImage ? 'Provided' : 'Missing'} />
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
                        .map((attribute) => product.attributes.find((row) => row.attributeId === attribute.attributeId)?.values.find((value) => value.attributeValueId === attribute.attributeValueId)?.attributeValue.value ?? '')
                        .filter(Boolean)
                        .join(' / ') || '—'}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{variants[index]?.effectiveDiscount ? formatMoney(variants[index].effectiveDiscount) : formatMoney(variants[index]?.effectiveSelling ?? null)}</TableCell>
                    <TableCell className="text-right tabular-nums">{variants[index]?.effectiveDiscount ? formatMoney(variants[index]?.effectiveSelling ?? null) : '—'}</TableCell>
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
          <>
            <ProductStatusActions
              productId={product.id}
              productTitle={product.title}
              status={product.status}
              canArchive={user.isSuperAdmin || can(user, 'products.archive')}
              canRestore={user.isSuperAdmin || can(user, 'products.restore')}
            />
            {canEdit ? (
              <Button asChild size="sm">
                <Link href={`/products/${product.id}/edit`}>
                  <Pencil className="size-4" /> Edit
                </Link>
              </Button>
            ) : null}
          </>
        }
      />

      <ProductDetailTabs
        defaultTab={focusedStockItemId ? 'variants' : undefined}
        tabs={[
          { id: 'overview', label: 'Overview', content: overview },
          { id: 'variants', label: `Variants & pricing (${Math.max(variants.length, 1)})`, content: variantsTab },
          { id: 'inventory', label: 'Inventory', content: inventoryTab },
          { id: 'content', label: 'Content & media', content: contentTab },
          { id: 'ecommerce', label: 'Ecommerce', content: ecommerceTab },
          ...(productReviews ? [{ id: 'reviews', label: `Reviews (${productReviews.sites.length} site${productReviews.sites.length === 1 ? '' : 's'})`, content: <ProductReviewsPanel data={productReviews} /> }] : []),
          { id: 'activity', label: 'Activity', content: activityTab },
        ]}
      />
    </div>
  );
}

function Field({ label, value }: { label: string; value: string }) {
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

function StockBalanceFigure({ label, value }: { label: string; value: number }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs uppercase tracking-wide text-muted-foreground">{label}</dt>
      <dd className="mt-0.5 font-medium tabular-nums">{value}</dd>
    </div>
  );
}
