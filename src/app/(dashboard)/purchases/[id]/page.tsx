import type { Metadata } from 'next';
import Link from 'next/link';
import { PackageCheck, Pencil, Truck } from 'lucide-react';

import { PageHeader } from '@/components/shared/page-header';
import { StatusBadge } from '@/components/shared/status-badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { PurchaseActions } from '@/features/purchases/ui/components//purchase-actions';
import { ExtraReceivedForm } from '@/features/purchases/ui/components//extra-received-form';
import { ReceiptCorrectionForm } from '@/features/purchases/ui/components//receipt-correction-form';
import { ConfirmReceiptButton, DeleteReceiptButton, ReceiptItemEditor } from '@/features/purchases/ui/components//receipt-management';
import { getPurchaseDetail, loadPurchaseDetailPage } from '@/features/purchases/server';
import { pendingOf } from '@/features/purchases/shared';
import {
  purchaseAttributePrecedence,
  sortPurchaseDraft,
  sortPurchaseLines,
} from '@/features/purchases/domain/purchase-sorting';
import {
  PurchaseDetailLines,
  type PurchaseDetailGroup,
  type PurchaseDetailLineRow,
} from '@/features/purchases/ui/components//purchase-detail-lines';

/** The group as it is assembled (the sorter consumes `variants`). */
type DetailGroupBuilder = Omit<PurchaseDetailGroup, 'lines'> & {
  attributes: Array<{ attributeId: string; imagePriority: number }>;
  variants: PurchaseDetailLineRow[];
};
import { attributeImageMap, resolveStockItemImage } from '@/features/catalogue/shared';
import { formatMoney } from '@/lib/money';
import { formatDate, formatDateTime } from '@/lib/dates';
import { loadOr404 } from '@/lib/not-found';
import { requirePermission } from '@/lib/auth/authorize';

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const user = await requirePermission('purchases.view');
  const { id } = await params;
  try {
    const purchase = await getPurchaseDetail(id, user);
    return { title: purchase.code };
  } catch {
    return { title: 'Purchase' };
  }
}

export default async function PurchaseDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requirePermission('purchases.view');
  const { id } = await params;
  const {
    purchase,
    showCosts,
    canReceive,
    canEdit,
    canComplete,
    canCancel,
    canAdjustExtra,
    canCorrectReceipt,
    extraUnits,
    hasExtra,
    hasReceiptHistory,
    hasDraftReceipts,
    draftReservedUnits,
    correctionLines,
    receivedValue,
    orderedUnits,
    receivedUnits,
    lostUnits,
    pendingUnits,
    receiptPurchaseLines,
  } = await loadOr404(() => loadPurchaseDetailPage(id, user));

  /*
   * Lines grouped by base product for the detail view. Purely presentational:
   * every row keeps its own purchase-line id, quantities and cost, so the
   * extra-received, receipt-correction and receipt-management flows further
   * down (which still consume purchase.lines) are untouched. The groups use
   * the shared purchase order — base products by base SKU, variants by their
   * generation attribute precedence — the same order the create, edit and
   * receiving surfaces show. Collapsing happens client-side only.
   */
  const draftReservedByLine = new Map(receiptPurchaseLines.map((line) => [line.id, line.draftReservedQuantity]));
  const groupsByProduct = new Map<string, DetailGroupBuilder>();
  const precedenceByProduct = new Map<string, string[]>();
  for (const line of purchase.lines) {
    const productId = line.stockItem.productId;
    const product = line.stockItem.product;
    if (!groupsByProduct.has(productId)) {
      precedenceByProduct.set(productId, purchaseAttributePrecedence(product.attributes));
      groupsByProduct.set(productId, {
        productId,
        title: line.snapshotTitle,
        baseSku: product.baseSku,
        imageUrl: product.primaryImage,
        attributes: product.attributes.map((attribute) => ({
          attributeId: attribute.attributeId,
          imagePriority: attribute.imagePriority,
        })),
        variants: [],
      });
    }
    const variantAttributes = line.stockItem.variant?.attributes ?? [];
    const valueByAttribute = new Map(variantAttributes.map((attribute) => [attribute.attributeId, attribute.attributeValue.value] as const));
    groupsByProduct.get(productId)!.variants.push({
      id: line.id,
      sku: line.snapshotSku,
      variantLabel: line.snapshotVariantLabel,
      title: line.snapshotTitle,
      productId,
      imageUrl: resolveStockItemImage({
        stockItemImage: line.stockItem.imageUrl,
        variant: line.stockItem.variant
          ? {
              imageUrl: line.stockItem.variant.imageUrl,
              attributeValueIds: variantAttributes.map((attribute) => attribute.attributeValueId),
            }
          : null,
        attributeImages: attributeImageMap(product.attributes),
        productImage: product.primaryImage,
      }),
      chips: precedenceByProduct
        .get(productId)!
        .map((attributeId) => valueByAttribute.get(attributeId) ?? '')
        .filter((value) => value !== ''),
      orderedQuantity: line.orderedQuantity,
      receivedQuantity: line.receivedQuantity,
      lostQuantity: line.lostQuantity,
      extraReceivedQuantity: line.extraReceivedQuantity,
      pendingQuantity: pendingOf(line),
      draftReservedQuantity: draftReservedByLine.get(line.id) ?? 0,
      unitCostText: showCosts && line.unitCost !== null ? formatMoney(line.unitCost) : null,
    });
  }
  // Sort with the shared order, then present as plain groups (the sorter's
  // variant key name is internal; the component exposes `lines`).
  const detailGroups: PurchaseDetailGroup[] = sortPurchaseDraft([...groupsByProduct.values()]).map(
    ({ productId, title, baseSku, imageUrl, variants }) => ({ productId, title, baseSku, imageUrl, lines: variants }),
  );

  return (
    <div className="space-y-5">
      <PageHeader
        title={purchase.code}
        description={
          <span className="flex flex-wrap items-center gap-2 text-sm">
            <StatusBadge status={purchase.status} />
            <Badge variant="outline">{purchase.store.name}</Badge>
            <span className="text-muted-foreground">Purchase date {formatDate(purchase.purchaseDate)}</span>
            <span className="text-muted-foreground">
              · {receivedUnits}/{orderedUnits} received{lostUnits > 0 ? ` · ${lostUnits} lost` : ''}
              {hasExtra ? ` · ${extraUnits} extra received` : ''}
              {draftReservedUnits > 0 ? ` · ${draftReservedUnits} in draft` : ''}
            </span>
          </span>
        }
        breadcrumbs={[{ label: 'Purchases', href: '/purchases' }, { label: purchase.code }]}
        actions={
          <>
            {canEdit ? (
              <Button asChild variant="outline">
                <Link href={`/purchases/${purchase.id}/edit`}>
                  <Pencil className="size-4" /> Edit
                </Link>
              </Button>
            ) : null}
            {canReceive ? (
              <Button asChild>
                <Link href={`/purchases/${purchase.id}/receive`}>
                  <PackageCheck className="size-4" /> Receive goods
                </Link>
              </Button>
            ) : null}
            <PurchaseActions
              purchaseId={purchase.id}
              purchaseCode={purchase.code}
              status={purchase.status}
              pendingUnits={pendingUnits}
              canComplete={canComplete}
              canCancel={canCancel}
              hasReceiptHistory={hasReceiptHistory}
            />
          </>
        }
      />
      <div className="grid gap-4 lg:grid-cols-[1fr_320px]">
        <div className="space-y-4">
          <Card>
            <CardHeader>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <CardTitle className="text-base">Lines</CardTitle>
                <div className="flex flex-wrap items-center gap-2">
                  {canCorrectReceipt ? (
                    <ReceiptCorrectionForm purchaseId={purchase.id} lines={correctionLines} />
                  ) : null}
                  {canAdjustExtra ? (
                    <ExtraReceivedForm
                      purchaseId={purchase.id}
                      // Same shared purchase order as the grouped lines; the
                      // line ids stay the purchase lines' own.
                      lines={sortPurchaseLines(
                        purchase.lines.map((line) => ({
                          id: line.id,
                          baseSku: line.stockItem.product.baseSku,
                          sku: line.snapshotSku,
                          attributes: (line.stockItem.variant?.attributes ?? []).map((attribute) => ({
                            attributeId: attribute.attributeId,
                            value: attribute.attributeValue.value,
                          })),
                          productAttributes: line.stockItem.product.attributes.map((attribute) => ({
                            attributeId: attribute.attributeId,
                            imagePriority: attribute.imagePriority,
                          })),
                          title: line.snapshotTitle,
                          extraReceivedQuantity: line.extraReceivedQuantity,
                        })),
                      ).map(({ id, sku, title, extraReceivedQuantity }) => ({ id, sku, title, extraReceivedQuantity }))}
                    />
                  ) : null}
                </div>
              </div>
            </CardHeader>
            <CardContent className="p-0">
              <PurchaseDetailLines groups={detailGroups} showCosts={showCosts} />
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">Receipts</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              {hasDraftReceipts ? (
                <p className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-300">
                  One or more receipts are drafts awaiting confirmation. Their quantities have not entered Available yet — confirm each receipt below (or remove it) to settle them.
                </p>
              ) : null}
              {purchase.receipts.length === 0 ? (
                <EmptyState icon={Truck} title="Nothing received yet" description="Receipts are saved as drafts and their stock enters Available only when the receipt is confirmed." />
              ) : (
                purchase.receipts.map((receipt) => {
                  const isDraft = !receipt.deletedAt && !receipt.confirmedAt;
                  const isConfirmed = !receipt.deletedAt && receipt.confirmedAt;
                  return (
                  <div key={receipt.id} className="rounded-lg border">
                    <div className="flex flex-wrap items-center justify-between gap-2 border-b bg-muted/30 px-3 py-2">
                      <div>
                        <div className="flex flex-wrap items-center gap-2">
                          <p className="font-mono text-sm font-medium">{receipt.code}</p>
                          {isDraft ? <Badge variant="warning">Draft · awaiting confirmation</Badge> : null}
                          {isConfirmed ? <Badge variant="success">Confirmed</Badge> : null}
                          {receipt.deletedAt ? <Badge variant="destructive">Removed</Badge> : null}
                        </div>
                        <p className="text-xs text-muted-foreground">
                          {formatDateTime(receipt.receivedAt)} · {receipt.receivedByName ?? 'Unknown'} · {receipt.store.name}
                        </p>
                        {isConfirmed ? (
                          <p className="mt-1 text-xs text-muted-foreground">
                            Confirmed {formatDateTime(receipt.confirmedAt!)} by {receipt.confirmedByName ?? 'Unknown'} — immutable.
                          </p>
                        ) : null}
                        {isDraft ? (
                          <p className="mt-1 text-xs text-amber-700 dark:text-amber-400">
                            Awaiting confirmation — stock has not entered Available yet. Confirm the receipt to move it.
                          </p>
                        ) : null}
                        {receipt.deletedAt ? (
                          <p className="mt-1 text-xs text-destructive">
                            Removed {formatDateTime(receipt.deletedAt)} by {receipt.deletedByName ?? 'Unknown'}
                            {receipt.deleteReason ? ` · ${receipt.deleteReason}` : ''}
                          </p>
                        ) : null}
                      </div>
                      {canReceive && !receipt.deletedAt && isDraft ? (
                        <div className="flex flex-wrap items-center gap-1">
                          <ConfirmReceiptButton
                            purchaseId={purchase.id}
                            receiptId={receipt.id}
                            receiptCode={receipt.code}
                            unitCount={receipt.lines.filter((line) => !line.deletedAt).reduce((total, line) => total + line.quantity, 0)}
                            hasExtra={receipt.lines.some((line) => !line.deletedAt && line.isExtraReceived)}
                          />
                          <ReceiptItemEditor
                            purchaseId={purchase.id}
                            receiptId={receipt.id}
                            receiptCode={receipt.code}
                            purchaseLines={receiptPurchaseLines}
                            receiptItems={receipt.lines.map((line) => ({
                              purchaseLineId: line.purchaseLineId,
                              quantity: line.quantity,
                              unitCost: showCosts ? line.unitCost.toString() : '',
                              isExtraReceived: line.isExtraReceived,
                              deletedAt: line.deletedAt,
                            }))}
                            showCosts={showCosts}
                          />
                          <DeleteReceiptButton purchaseId={purchase.id} receiptId={receipt.id} receiptCode={receipt.code} />
                        </div>
                      ) : null}
                    </div>
                    <div className="divide-y">
                      {receipt.lines.map((line) => {
                        const reversedQuantity = line.inventoryMovements
                          .filter((movement) => movement.reversesMovementId !== null)
                          .reduce((sum, movement) => sum + movement.quantity, 0);
                        return (
                          <div key={line.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
                            <span className="min-w-0 flex-1">
                              <span className="flex flex-wrap items-center gap-2 break-words">
                                {line.snapshotTitle}
                                {line.isExtraReceived ? <Badge variant="warning">Extra received</Badge> : null}
                                {line.deletedAt ? <Badge variant="muted">Item removed</Badge> : null}
                              </span>
                              <span className="block break-all font-mono text-xs text-muted-foreground">{line.snapshotSku}</span>
                              {line.deletedAt ? (
                                <span className="block text-xs text-destructive">
                                  Removed {formatDateTime(line.deletedAt)} by {line.deletedByName ?? 'Unknown'}
                                  {line.deleteReason ? ` · ${line.deleteReason}` : ''}
                                </span>
                              ) : null}
                              {reversedQuantity > 0 ? (
                                <span className="block text-xs text-muted-foreground">
                                  {line.quantity} current · {reversedQuantity} reversed in the ledger
                                </span>
                              ) : null}
                            </span>
                            <span className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
                              <span className="tabular-nums">×{line.quantity}</span>
                              {showCosts ? <span className="tabular-nums">@ {formatMoney(line.unitCost)}</span> : null}
                              {showCosts ? <span className="font-medium tabular-nums">{formatMoney(line.lineTotal)}</span> : null}
                            </span>
                          </div>
                        );
                      })}
                    </div>
                    {receipt.note ? <p className="border-t px-3 py-2 text-xs text-muted-foreground">Note: {receipt.note}</p> : null}
                  </div>
                  );
                })
              )}
            </CardContent>
          </Card>
        </div>
        <div className="space-y-4">
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Vendor</CardTitle>
            </CardHeader>
            <CardContent className="space-y-2 text-sm">
              <p className="font-medium">{purchase.vendor?.name ?? purchase.vendorName ?? 'Not recorded'}</p>
              {purchase.vendorContactPerson ? <p className="text-muted-foreground">{purchase.vendorContactPerson}</p> : null}
              {purchase.vendorPhone ? <p className="tabular-nums text-muted-foreground">{purchase.vendorPhone}</p> : null}
              {purchase.vendorEmail ? <p className="text-muted-foreground">{purchase.vendorEmail}</p> : null}
              {purchase.vendorAddress ? <p className="text-muted-foreground">{purchase.vendorAddress}</p> : null}
              {purchase.invoiceNo ? (
                <p className="flex justify-between gap-2 border-t pt-2">
                  <span className="text-muted-foreground">Invoice</span>
                  <span className="font-mono">{purchase.invoiceNo}</span>
                </p>
              ) : null}
              <p className="border-t pt-2 text-xs text-muted-foreground">Vendor details are stored on this purchase snapshot only.</p>
            </CardContent>
          </Card>
          {showCosts ? (
            <Card>
              <CardHeader>
                <CardTitle className="text-base">Costs</CardTitle>
              </CardHeader>
              <CardContent className="space-y-2 text-sm">
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Declared total</span>
                  <span className="tabular-nums">{formatMoney(purchase.declaredTotal)}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Extra charges</span>
                  <span className="tabular-nums">{formatMoney(purchase.extraCharge)}</span>
                </div>
                <div className="flex justify-between border-t pt-2 font-medium">
                  <span>Recorded received value</span>
                  <span className="tabular-nums">{formatMoney(receivedValue)}</span>
                </div>
                <p className="text-xs text-muted-foreground">
                  Received value sums actual receipt lines. Extra charges stay at header level and are never pushed into product costs.
                </p>
              </CardContent>
            </Card>
          ) : null}
          {purchase.completedAt ? (
            <Card>
              <CardHeader>
                <CardTitle className="text-base">Completion</CardTitle>
              </CardHeader>
              <CardContent className="space-y-1 text-sm">
                <p className="text-muted-foreground">
                  Complete · {formatDateTime(purchase.completedAt)} · {purchase.completedByName ?? 'System'}
                </p>
                {lostUnits > 0 ? (
                  <p className="text-xs text-muted-foreground">
                    {lostUnits} ordered unit(s) never arrived and moved from In air to Lost in air.
                  </p>
                ) : null}
              </CardContent>
            </Card>
          ) : null}
          {purchase.note ? (
            <Card>
              <CardHeader>
                <CardTitle className="text-base">Note</CardTitle>
              </CardHeader>
              <CardContent>
                <p className="whitespace-pre-line text-sm text-muted-foreground">{purchase.note}</p>
              </CardContent>
            </Card>
          ) : null}
        </div>
      </div>
    </div>
  );
}
