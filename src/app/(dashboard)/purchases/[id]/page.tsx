import type { Metadata } from 'next';
import Link from 'next/link';
import { Package, PackageCheck, Truck } from 'lucide-react';
import { requirePermission } from '@/lib/auth/session';
import { prisma } from '@/lib/db';
import { PageHeader } from '@/components/shared/page-header';
import { StatusBadge } from '@/components/shared/status-badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { EmptyState } from '@/components/ui/empty-state';
import { PurchaseActions } from '@/features/purchases/components/purchase-actions';
import { getPurchaseDetail } from '@/features/purchases/purchase-service';
import { formatMoney } from '@/lib/money';
import { formatDate, formatDateTime } from '@/lib/dates';
import { loadOr404 } from '@/lib/not-found';

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const { id } = await params;
  const purchase = await prisma.purchase.findUnique({ where: { id }, select: { code: true } });
  return { title: purchase?.code ?? 'Purchase' };
}

export default async function PurchaseDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requirePermission('purchases.view');
  const { id } = await params;
  const purchase = await loadOr404(() => getPurchaseDetail(id));
  const showCosts = user.isAdministrator || user.permissions.has('costs.view');
  // A purchase is closed once complete: pending quantity has become lost in air,
  // so there is nothing left to receive or correct.
  const isOpen = purchase.status !== 'COMPLETE';
  const canReceive = (user.isAdministrator || user.permissions.has('purchases.receive')) && isOpen;
  const canComplete = (user.isAdministrator || user.permissions.has('purchases.complete')) && isOpen;

  const totals = purchase.lines.reduce(
    (acc, line) => {
      acc.ordered += line.orderedQuantity;
      acc.received += line.receivedQuantity;
      acc.lost += line.lostQuantity;
      acc.pending += line.orderedQuantity - line.receivedQuantity - line.lostQuantity;
      return acc;
    },
    { ordered: 0, received: 0, lost: 0, pending: 0 },
  );

  const receipts = await prisma.purchaseReceipt.findMany({
    where: { purchaseId: purchase.id },
    orderBy: { receivedAt: 'asc' },
    include: {
      store: { select: { name: true } },
      lines: { orderBy: { snapshotTitle: 'asc' } },
    },
  });
  const receivedValue = receipts
    .flatMap((receipt) => receipt.lines)
    .reduce((sum, line) => sum + Number(line.quantity) * Number(line.unitCost?.toString() ?? 0), 0);

  return (
    <div className="space-y-5">
      <PageHeader
        title={purchase.code}
        description={
          <span className="flex flex-wrap items-center gap-2 text-sm">
            <StatusBadge status={purchase.status} />
            <Badge variant="outline">{purchase.store?.name ?? 'No store'}</Badge>
            <span className="text-muted-foreground">Purchase date {formatDate(purchase.purchaseDate)}</span>
            <span className="text-muted-foreground">
              · {totals.received}/{totals.ordered} units received
            </span>
          </span>
        }
        breadcrumbs={[{ label: 'Purchases', href: '/purchases' }, { label: purchase.code }]}
        actions={
          <>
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
              pendingQuantity={totals.pending}
              canComplete={canComplete}
            />
          </>
        }
      />
      <div className="grid gap-4 lg:grid-cols-[1fr_320px]">
        <div className="space-y-4">
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Lines</CardTitle>
            </CardHeader>
            <CardContent className="p-0">
              <Table>
                <TableHeader>
                  <TableRow className="bg-muted/40 hover:bg-muted/40">
                    <TableHead className="pl-6">Item</TableHead>
                    <TableHead className="text-right">Ordered</TableHead>
                    <TableHead className="text-right">Received</TableHead>
                    <TableHead className="text-right">Pending</TableHead>
                    <TableHead className="text-right">Lost</TableHead>
                    {showCosts ? <TableHead className="pr-6 text-right">Unit cost</TableHead> : null}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {purchase.lines.map((line) => {
                    const pending = line.orderedQuantity - line.receivedQuantity - line.lostQuantity;
                    return (
                      <TableRow key={line.id}>
                        <TableCell className="pl-6">
                          <div className="flex min-w-0 items-center gap-2.5">
                            {line.variant.product.primaryImage ?? line.variant.imageUrl ? (
                              // eslint-disable-next-line @next/next/no-img-element
                              <img
                                src={(line.variant.product.primaryImage ?? line.variant.imageUrl) as string}
                                alt=""
                                className="size-10 shrink-0 rounded border object-cover"
                              />
                            ) : (
                              <span className="flex size-10 shrink-0 items-center justify-center rounded border bg-muted text-muted-foreground">
                                <Package className="size-4" aria-hidden />
                              </span>
                            )}
                            <Link href={`/products/${line.variant.product.id ?? ''}`} className="min-w-0 hover:underline">
                              <p className="text-sm font-medium">{line.snapshotTitle}</p>
                              <p className="font-mono text-xs text-muted-foreground">
                                {line.snapshotSku}
                                {line.snapshotVariantLabel ? ` · ${line.snapshotVariantLabel}` : ''}
                              </p>
                            </Link>
                          </div>
                        </TableCell>
                        <TableCell className="text-right tabular-nums">{line.orderedQuantity}</TableCell>
                        <TableCell className="text-right tabular-nums">{line.receivedQuantity}</TableCell>
                        <TableCell className="text-right tabular-nums">
                          {pending > 0 ? <Badge variant="warning">{pending}</Badge> : <span className="text-muted-foreground">—</span>}
                        </TableCell>
                        <TableCell className="text-right tabular-nums">{line.lostQuantity > 0 ? line.lostQuantity : '—'}</TableCell>
                        {showCosts ? <TableCell className="pr-6 text-right tabular-nums">{formatMoney(line.unitCost)}</TableCell> : null}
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
              {receipts.length === 0 ? (
                <EmptyState
                  icon={Truck}
                  title="Nothing received yet"
                  description="Receiving moves the goods out of In air and onto this store's On hand shelf."
                />
              ) : (
                receipts.map((receipt) => (
                  <div key={receipt.id} className="rounded-lg border">
                    <div className="flex flex-wrap items-center justify-between gap-2 border-b bg-muted/30 px-3 py-2">
                      <div>
                        <p className="font-mono text-sm font-medium">{receipt.code}</p>
                        <p className="text-xs text-muted-foreground">
                          {formatDateTime(receipt.receivedAt)} · {receipt.store.name} · {receipt.receivedByName ?? 'Unknown'}
                        </p>
                      </div>
                    </div>
                    <div className="divide-y">
                      {receipt.lines.map((line) => (
                        <div key={line.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
                          <span className="min-w-0 flex-1">
                            <span className="block break-words">{line.snapshotTitle}</span>
                            <span className="block break-all font-mono text-xs text-muted-foreground">{line.snapshotSku}</span>
                          </span>
                          <span className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
                            <span className="tabular-nums">×{line.quantity}</span>
                            {showCosts ? <span className="tabular-nums">@ {formatMoney(line.unitCost)}</span> : null}
                            {showCosts ? (
                              <span className="font-medium tabular-nums">
                                {formatMoney((Number(line.quantity) * Number(line.unitCost?.toString() ?? 0)).toFixed(2))}
                              </span>
                            ) : null}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                ))
              )}
            </CardContent>
          </Card>
        </div>
        <div className="space-y-4">
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Supplier</CardTitle>
            </CardHeader>
            <CardContent className="space-y-2 text-sm">
              <p className="font-medium">{purchase.vendorName}</p>
              {purchase.vendor ? (
                <>
                  {purchase.vendor.contactPerson ? <p className="text-muted-foreground">{purchase.vendor.contactPerson}</p> : null}
                  {purchase.vendor.phone ? <p className="tabular-nums text-muted-foreground">{purchase.vendor.phone}</p> : null}
                  {purchase.vendor.email ? <p className="text-muted-foreground">{purchase.vendor.email}</p> : null}
                </>
              ) : null}
              {purchase.invoiceNo ? (
                <p className="flex justify-between gap-2 border-t pt-2">
                  <span className="text-muted-foreground">Invoice</span>
                  <span className="font-mono">{purchase.invoiceNo}</span>
                </p>
              ) : null}
              <p className="border-t pt-2 text-xs text-muted-foreground">
                The supplier name is captured on the purchase; catalog prices are never rewritten here.
              </p>
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Quantities</CardTitle>
            </CardHeader>
            <CardContent className="space-y-2 text-sm">
              <div className="flex justify-between">
                <span className="text-muted-foreground">Ordered</span>
                <span className="tabular-nums">{totals.ordered}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted-foreground">Received</span>
                <span className="tabular-nums">{totals.received}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted-foreground">Pending (in air)</span>
                <span className="tabular-nums">{totals.pending}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted-foreground">Lost in air</span>
                <span className="tabular-nums">{totals.lost}</span>
              </div>
              <p className="border-t pt-2 text-xs text-muted-foreground">Ordered = Received + Pending + Lost, always.</p>
            </CardContent>
          </Card>
          {showCosts ? (
            <Card>
              <CardHeader>
                <CardTitle className="text-base">Costs</CardTitle>
              </CardHeader>
              <CardContent className="space-y-2 text-sm">
                <div className="flex justify-between border-t pt-2 font-medium">
                  <span>Recorded received value</span>
                  <span className="tabular-nums">{formatMoney(receivedValue.toFixed(2))}</span>
                </div>
                <p className="text-xs text-muted-foreground">
                  This is what the supplier actually charged. It stays on the receipt and never overwrites the variant&apos;s cost.
                </p>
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
