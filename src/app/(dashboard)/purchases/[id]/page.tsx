import type { Metadata } from 'next';
import Link from 'next/link';
import { Package, PackageCheck, Pencil, Truck } from 'lucide-react';
import { requirePermission } from '@/lib/auth/session';
import { prisma } from '@/lib/db';
import { PageHeader } from '@/components/shared/page-header';
import { StatusBadge } from '@/components/shared/status-badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { EmptyState } from '@/components/ui/empty-state';
import { PurchaseActions } from '@/features/purchases/ui/components//purchase-actions';
import { ExtraReceivedForm } from '@/features/purchases/ui/components//extra-received-form';
import { ReceiptCorrectionForm } from '@/features/purchases/ui/components//receipt-correction-form';
import { DeleteReceiptButton, ReceiptItemEditor } from '@/features/purchases/ui/components//receipt-management';
import { getPurchaseDetail } from '@/features/purchases/server';
import { pendingOf, receivedValueOf } from '@/features/purchases/shared';
import { attributeImageMap, resolveStockItemImage } from '@/features/catalogue/shared';
import { formatMoney } from '@/lib/money';
import { formatDate, formatDateTime } from '@/lib/dates';
import { loadOr404 } from '@/lib/not-found';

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
  const purchase = await loadOr404(() => getPurchaseDetail(id, user));
  const showCosts = user.isAdministrator || user.permissions.has('costs.view');
  const isClosed = purchase.status === 'COMPLETE' || purchase.status === 'CANCELLED';
  const canReceive = (user.isAdministrator || user.permissions.has('purchases.receive')) && !isClosed;
  const canEdit = (user.isAdministrator || user.permissions.has('purchases.edit')) && !isClosed;
  const canComplete = (user.isAdministrator || user.permissions.has('purchases.complete')) && !isClosed;
  const canCancel = (user.isAdministrator || user.permissions.has('purchases.cancel')) && !isClosed;
  /*
   * Extra received is the one correction that survives Complete (policy §3.6),
   * and only opens once every ordered unit has arrived (§3.3.2).
   */
  const canAdjustExtra =
    (user.isAdministrator || user.permissions.has('purchases.extra_received')) &&
    purchase.status !== 'CANCELLED' &&
    purchase.lines.every((line) => pendingOf(line) === 0 && line.lostQuantity === 0);
  const extraUnits = purchase.lines.reduce((total, line) => total + line.extraReceivedQuantity, 0);
  const hasExtra = extraUnits !== 0;
  const canCorrectReceipt = (user.isAdministrator || user.permissions.has('purchases.receive')) && !isClosed;
  // Available stock at the purchase's store is the only quantity a receipt
  // correction may take back from the saleable bucket.
  const availableRows = canCorrectReceipt
    ? await prisma.inventoryBalance.findMany({
        where: { storeId: purchase.storeId, bucket: 'AVAILABLE', stockItemId: { in: purchase.lines.map((line) => line.stockItemId) } },
        select: { stockItemId: true, quantity: true },
      })
    : [];
  const availableByItem = new Map(availableRows.map((row) => [row.stockItemId, row.quantity]));
  const correctionLines = purchase.receipts
    .filter((receipt) => !receipt.deletedAt)
    .flatMap((receipt) => receipt.lines
      .filter((line) => !line.deletedAt && !line.isExtraReceived)
      .map((line) => ({
        id: line.id,
        receiptCode: receipt.code,
        sku: line.snapshotSku,
        title: line.snapshotTitle,
        remainingQuantity: line.quantity,
        available: availableByItem.get(line.stockItemId) ?? 0,
      })));
  const receivedValue = receivedValueOf(purchase.receipts);
  const orderedUnits = purchase.lines.reduce((total, line) => total + line.orderedQuantity, 0);
  const receivedUnits = purchase.lines.reduce((total, line) => total + line.receivedQuantity, 0);
  const lostUnits = purchase.lines.reduce((total, line) => total + line.lostQuantity, 0);
  const pendingUnits = purchase.lines.reduce((total, line) => total + pendingOf(line), 0);
  const receiptPurchaseLines = purchase.lines.map((line) => ({
    id: line.id,
    sku: line.snapshotSku,
    title: line.snapshotTitle,
    orderedQuantity: line.orderedQuantity,
    receivedQuantity: line.receivedQuantity,
    lostQuantity: line.lostQuantity,
    unitCost: showCosts ? (line.unitCost?.toString() ?? null) : null,
  }));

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
              receivedUnits={receivedUnits}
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
                      lines={purchase.lines.map((line) => ({
                        id: line.id,
                        sku: line.snapshotSku,
                        title: line.snapshotTitle,
                        extraReceivedQuantity: line.extraReceivedQuantity,
                      }))}
                    />
                  ) : null}
                </div>
              </div>
            </CardHeader>
            <CardContent className="p-0">
              <Table>
                <TableHeader>
                  <TableRow className="bg-muted/40 hover:bg-muted/40">
                    <TableHead className="pl-6">Item</TableHead>
                    <TableHead className="text-right">Ordered</TableHead>
                    <TableHead className="text-right">Received</TableHead>
                    <TableHead className="text-right">Lost</TableHead>
                    <TableHead className="text-right">Pending</TableHead>
                    <TableHead className="text-right">Extra</TableHead>
                    {showCosts ? <TableHead className="text-right">Unit cost</TableHead> : null}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {purchase.lines.map((line) => {
                    const imageUrl = resolveStockItemImage({
                      stockItemImage: line.stockItem.imageUrl,
                      variant: line.stockItem.variant
                        ? {
                            imageUrl: line.stockItem.variant.imageUrl,
                            attributeValueIds: line.stockItem.variant.attributes.map((attribute) => attribute.attributeValueId),
                          }
                        : null,
                      attributeImages: attributeImageMap(line.stockItem.product.attributes),
                      productImage: line.stockItem.product.primaryImage,
                    });
                    const pending = pendingOf(line);
                    return (
                      <TableRow key={line.id}>
                        <TableCell className="pl-6">
                          <div className="flex min-w-0 items-center gap-2.5">
                            {imageUrl ? (
                              // eslint-disable-next-line @next/next/no-img-element
                              <img src={imageUrl} alt="" className="size-10 shrink-0 rounded border object-cover" />
                            ) : (
                              <span className="flex size-10 shrink-0 items-center justify-center rounded border bg-muted text-muted-foreground">
                                <Package className="size-4" aria-hidden />
                              </span>
                            )}
                            <Link href={`/products/${line.stockItem.productId}`} className="min-w-0 hover:underline">
                              <p className="break-words text-sm font-medium">{line.snapshotTitle}</p>
                              <p className="font-mono text-xs text-muted-foreground">
                                {line.snapshotSku}
                                {line.snapshotVariantLabel ? ` · ${line.snapshotVariantLabel}` : ''}
                              </p>
                            </Link>
                          </div>
                        </TableCell>
                        <TableCell className="text-right tabular-nums">{line.orderedQuantity}</TableCell>
                        <TableCell className="text-right tabular-nums">
                          {line.receivedQuantity}
                          {pending > 0 ? <Badge variant="warning" className="ml-1">{pending} left</Badge> : null}
                        </TableCell>
                        <TableCell className="text-right tabular-nums">
                          {line.lostQuantity > 0 ? <span className="text-destructive">{line.lostQuantity}</span> : '—'}
                        </TableCell>
                        <TableCell className="text-right tabular-nums">{pending}</TableCell>
                        <TableCell className="text-right tabular-nums">
                          {line.extraReceivedQuantity !== 0 ? <span className="text-amber-600">{line.extraReceivedQuantity}</span> : '—'}
                        </TableCell>
                        {showCosts ? <TableCell className="text-right tabular-nums">{line.unitCost ? formatMoney(line.unitCost) : '—'}</TableCell> : null}
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">Receipts</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              {purchase.receipts.length === 0 ? (
                <EmptyState icon={Truck} title="Nothing received yet" description="Units sit in In air until a receipt moves them into the store's Available balance." />
              ) : (
                purchase.receipts.map((receipt) => (
                  <div key={receipt.id} className="rounded-lg border">
                    <div className="flex flex-wrap items-center justify-between gap-2 border-b bg-muted/30 px-3 py-2">
                      <div>
                        <div className="flex flex-wrap items-center gap-2">
                          <p className="font-mono text-sm font-medium">{receipt.code}</p>
                          {receipt.deletedAt ? <Badge variant="destructive">Removed</Badge> : null}
                        </div>
                        <p className="text-xs text-muted-foreground">
                          {formatDateTime(receipt.receivedAt)} · {receipt.receivedByName ?? 'Unknown'} · {receipt.store.name}
                        </p>
                        {receipt.deletedAt ? (
                          <p className="mt-1 text-xs text-destructive">
                            Removed {formatDateTime(receipt.deletedAt)} by {receipt.deletedByName ?? 'Unknown'}
                            {receipt.deleteReason ? ` · ${receipt.deleteReason}` : ''}
                          </p>
                        ) : null}
                      </div>
                      {canReceive && !receipt.deletedAt ? (
                        <div className="flex flex-wrap items-center gap-1">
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
                ))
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
