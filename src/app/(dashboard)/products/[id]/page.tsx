import type { Metadata } from 'next';
import Link from 'next/link';
import { Pencil, Package, Star } from 'lucide-react';
import { PageHeader } from '@/components/shared/page-header';
import { StatusBadge } from '@/components/shared/status-badge';
import { CopyButton } from '@/components/shared/copy-button';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { EmptyState } from '@/components/ui/empty-state';
import { ProductStatusActions } from '@/features/catalogue/ui/components//product-status-actions';
import { CostEditor } from '@/features/catalogue/ui/components//cost-editor';
import { getProductTitle } from '@/features/catalogue/server';
import { loadProductDetailPage } from '@/features/catalogue/server';
import { BUCKET_LABELS } from '@/features/inventory/shared';
import { attributeImageMap, resolveStockItemImage } from '@/features/catalogue/shared';
import { formatMoney } from '@/lib/money';
import { formatDateTime } from '@/lib/dates';

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const { id } = await params;
  const title = await getProductTitle(id);
  return { title: title ?? 'Product' };
}

export default async function ProductDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { user, context, storeId, showCosts, canViewMovements, product, balances, scopedBalances, movements, totalStock, estimatedValue } =
    await loadProductDetailPage(id);
  const attributeImages = attributeImageMap(product.attributes);
  const imageForStockItem = (item: (typeof product.stockItems)[number]) => {
    const variant = product.variants.find((candidate) => candidate.id === item.variantId);
    return resolveStockItemImage({
      stockItemImage: item.imageUrl,
      variant: variant
        ? {
            imageUrl: variant.imageUrl,
            attributeValueIds: variant.attributes.map((attribute) => attribute.attributeValueId),
          }
        : null,
      attributeImages,
      productImage: product.primaryImage,
    });
  };
  const canEdit = user.isAdministrator || user.permissions.has('products.edit');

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
          </span>
        }
        breadcrumbs={[{ label: 'Products', href: '/products' }, { label: product.title }]}
        actions={
          <>
            <ProductStatusActions
              productId={product.id}
              productTitle={product.title}
              status={product.status}
              canArchive={user.isAdministrator || user.permissions.has('products.archive')}
              canRestore={user.isAdministrator || user.permissions.has('products.restore')}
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

      <div className="grid gap-4 lg:grid-cols-[1fr_320px]">
        <div className="space-y-4">
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Overview</CardTitle>
            </CardHeader>
            <CardContent className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1">
                <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Category</p>
                <p className="text-sm">{product.category.name}</p>
              </div>
              <div className="space-y-1">
                <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Brand</p>
                <p className="text-sm">{product.brand?.name ?? '—'}</p>
              </div>
              <div className="space-y-1">
                <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Selling price</p>
                <p className="text-sm font-medium tabular-nums">{formatMoney(product.sellingPrice)}</p>
              </div>
              <div className="space-y-1">
                <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Discount price</p>
                <p className="text-sm tabular-nums">{product.discountPrice ? formatMoney(product.discountPrice) : '—'}</p>
              </div>
              <div className="space-y-1">
                <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Stock on hand</p>
                <p className="text-sm font-medium tabular-nums">
                  {totalStock}
                  {storeId ? ' in this store' : ' across stores'}
                </p>
              </div>
              <div className="space-y-1">
                <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Updated</p>
                <p className="text-sm">{formatDateTime(product.updatedAt)}</p>
              </div>
              {product.description ? (
                <div className="space-y-1 sm:col-span-2">
                  <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Description</p>
                  <p className="whitespace-pre-line text-sm text-muted-foreground">{product.description}</p>
                </div>
              ) : null}
            </CardContent>
          </Card>

          <Tabs defaultValue="variants">
            <TabsList>
              <TabsTrigger value="variants">Stock items ({product.stockItems.length})</TabsTrigger>
              <TabsTrigger value="stock">Balances</TabsTrigger>
              {canViewMovements ? <TabsTrigger value="movements">Ledger</TabsTrigger> : null}
              {showCosts ? <TabsTrigger value="costs">Cost history</TabsTrigger> : null}
            </TabsList>
            <TabsContent value="variants" className="mt-3">
              <div className="overflow-x-auto rounded-xl border bg-card">
                <Table>
                  <TableHeader>
                    <TableRow className="bg-muted/40 hover:bg-muted/40">
                      <TableHead>Variant</TableHead>
                      <TableHead>SKU</TableHead>
                      <TableHead>Barcode</TableHead>
                      <TableHead className="text-right">List price</TableHead>
                      <TableHead className="text-right">Selling price</TableHead>
                      {showCosts ? <TableHead className="text-right">Cost</TableHead> : null}
                      <TableHead className="text-right">Stock</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {product.stockItems.map((item) => {
                      const variant = product.variants.find((candidate) => candidate.id === item.variantId);
                      const imageUrl = imageForStockItem(item);
                      const itemBalances = scopedBalances.filter((balance) => balance.stockItemId === item.id);
                      const barcode = variant?.barcode ?? item.barcode ?? null;
                      return (
                        <TableRow key={item.id}>
                          <TableCell>
                            <div className="flex items-center gap-2">
                              {imageUrl ? (
                                // eslint-disable-next-line @next/next/no-img-element
                                <img
                                  src={imageUrl}
                                  alt=""
                                  className="size-8 shrink-0 rounded border object-cover"
                                />
                              ) : (
                                <span className="flex size-8 shrink-0 items-center justify-center rounded border bg-muted text-muted-foreground">
                                  <Package className="size-3.5" aria-hidden />
                                </span>
                              )}
                              <span className="font-medium">{variant?.label ?? 'Default'}</span>
                            </div>
                          </TableCell>
                          <TableCell className="font-mono text-xs">{item.sku}</TableCell>
                          <TableCell>
                            {barcode ? (
                              <span className="inline-flex items-center gap-1">
                                <span className="font-mono text-xs tabular-nums">{barcode}</span>
                                <CopyButton value={barcode} label="Barcode" />
                              </span>
                            ) : (
                              <span className="text-xs text-muted-foreground">Not assigned</span>
                            )}
                          </TableCell>
                          <TableCell className="text-right tabular-nums">{formatMoney(item.listPrice)}</TableCell>
                          <TableCell className="text-right tabular-nums">{formatMoney(item.sellingPrice)}</TableCell>
                          {showCosts ? (
                            <TableCell className="text-right">
                              <span className="inline-flex items-center gap-1 tabular-nums">
                                {formatMoney(variant?.cost)}
                                {variant ? (
                                  <CostEditor
                                    productId={product.id}
                                    variantId={variant.id}
                                    label={variant.label}
                                    currentCost={variant.cost?.toString() ?? null}
                                  />
                                ) : null}
                              </span>
                            </TableCell>
                          ) : null}
                          <TableCell className="text-right tabular-nums">{itemBalances.reduce((sum, balance) => sum + balance.onHand, 0)}</TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </div>
            </TabsContent>
            <TabsContent value="stock" className="mt-3">
              {context.stores.length === 0 ? (
                <EmptyState icon={Package} title="No visible stores" description="Ask an administrator to assign an active store to your account." />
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
                        <dl className="mt-2 grid grid-cols-2 gap-x-2 gap-y-2 text-xs sm:grid-cols-3">
                          <StockBalanceFigure label="On hand" value={balance.onHand} />
                          <StockBalanceFigure label="Booked" value={balance.booked} />
                          <StockBalanceFigure label="Available" value={balance.available} />
                          <StockBalanceFigure label="Incoming" value={balance.incomingTransit} />
                          <StockBalanceFigure label="Outgoing" value={balance.outgoingTransit} />
                          <StockBalanceFigure label="Damaged" value={balance.damaged} />
                        </dl>
                      </div>
                    ))}
                  </div>
                  <div className="hidden overflow-x-auto rounded-xl border bg-card md:block">
                    <Table className="min-w-[820px]">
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
            </TabsContent>
            {canViewMovements ? (
              <TabsContent value="movements" className="mt-3">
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
              </TabsContent>
            ) : null}
            {showCosts ? (
              <TabsContent value="costs" className="mt-3">
                <div className="space-y-2">
                  <p className="text-xs text-muted-foreground">
                    Unit cost lives on each variant and is snapshotted onto order lines. Purchase receipts keep the cost they were received at, so
                    changing it here never rewrites past receipts or profit.
                  </p>
                  {product.variants.map((variant) => {
                    const stockItem = product.stockItems.find((item) => item.variantId === variant.id);
                    return (
                      <div key={variant.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-card p-3 text-sm">
                        <div className="min-w-0">
                          <p className="font-medium">
                            {formatMoney(variant.cost)}
                            {stockItem ? <span className="ml-2 font-mono text-xs text-muted-foreground">{stockItem.sku}</span> : null}
                          </p>
                          <p className="text-xs text-muted-foreground">{variant.label}</p>
                        </div>
                        {stockItem ? (
                          <CostEditor
                            productId={product.id}
                            variantId={variant.id}
                            label={variant.label}
                            currentCost={variant.cost?.toString() ?? null}
                          />
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              </TabsContent>
            ) : null}
          </Tabs>
        </div>

        <div className="space-y-4">
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Primary image</CardTitle>
            </CardHeader>
            <CardContent>
              {product.primaryImage ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={product.primaryImage} alt={product.title} className="aspect-square w-full rounded-lg border object-cover" />
              ) : (
                <div className="flex aspect-square w-full items-center justify-center rounded-lg border border-dashed text-muted-foreground">
                  <Package className="size-8" aria-hidden />
                </div>
              )}
              {product.images.length > 1 ? (
                // @mobile-ok thumbnails are square and ~64px wide even on the narrowest phone
                <div className="mt-2 grid grid-cols-4 gap-1.5 sm:gap-2">
                  {product.images.slice(1).map((image) => (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img key={image.id} src={image.url} alt={image.alt ?? ''} className="aspect-square rounded border object-cover" />
                  ))}
                </div>
              ) : null}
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
                  Latest variant cost × on-hand units. Receipts keep their own recorded costs and no average costing is applied, so this is an
                  estimate only.
                </p>
              </CardContent>
            </Card>
          ) : null}
        </div>
      </div>
    </div>
  );
}

function bucketLabel(bucket: string | null): string {
  return bucket ? BUCKET_LABELS[bucket as keyof typeof BUCKET_LABELS] ?? bucket.replaceAll('_', ' ') : '—';
}

function StockBalanceFigure({ label, value }: { label: string; value: number }) {
  return (
    <div className="min-w-0">
      <dt className="text-[10px] uppercase tracking-wide text-muted-foreground">{label}</dt>
      <dd className="mt-0.5 font-medium tabular-nums">{value}</dd>
    </div>
  );
}
