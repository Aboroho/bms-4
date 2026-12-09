import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import Link from 'next/link';
import { ArrowRight, Pencil, Truck } from 'lucide-react';
import { requirePermission } from '@/lib/auth/session';
import { PageHeader } from '@/components/shared/page-header';
import { StatusBadge } from '@/components/shared/status-badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { TransferActions } from '@/features/inventory/components/transfer-actions';
import { getTransferDetail, transferAvailability } from '@/features/inventory/transfers';
import { DomainError } from '@/lib/errors';
import { formatDateTime } from '@/lib/dates';

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const { id } = await params;
  const transfer = await getTransferDetail(id).catch(() => null);
  return { title: transfer?.code ?? 'Transfer' };
}

export default async function TransferDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requirePermission('transfers.view');
  const { id } = await params;
  const transfer = await getTransferDetail(id).catch((error) => {
    if (error instanceof DomainError && error.code === 'NOT_FOUND') notFound();
    throw error;
  });
  const sendingAvailability =
    transfer.status === 'DRAFT' ? await transferAvailability(transfer.fromStoreId, transfer.lines.map((line) => line.stockItemId)) : [];
  const canSend = user.isAdministrator || user.permissions.has('transfers.create');
  const canReceive = user.isAdministrator || user.permissions.has('transfers.receive');
  const totalSent = transfer.lines.reduce((sum, line) => sum + line.quantity, 0);
  const totalReceived = transfer.lines.reduce((sum, line) => sum + line.receivedQuantity, 0);

  return (
    <div className="space-y-5">
      <PageHeader
        title={transfer.code}
        description={
          <span className="flex flex-wrap items-center gap-2 text-sm">
            <StatusBadge status={transfer.status === 'RECEIVED' ? 'RECEIVED_TRANSFER' : transfer.status} />
            <span className="text-muted-foreground">{transfer.fromStore.name}</span>
            <ArrowRight className="size-3.5" aria-hidden />
            <span className="text-muted-foreground">{transfer.toStore.name}</span>
          </span>
        }
        breadcrumbs={[{ label: 'Transfers', href: '/transfers' }, { label: transfer.code }]}
        actions={
          <>
          {transfer.status === 'DRAFT' ? (
            <Button asChild variant="outline">
              <Link href={`/transfers/${transfer.id}/edit`}>
                <Pencil className="size-4" /> Edit draft
              </Link>
            </Button>
          ) : null}
          <TransferActions
            transferId={transfer.id}
            code={transfer.code}
            status={transfer.status}
            version={transfer.version}
            lines={transfer.lines.map((line) => ({ id: line.id, quantity: line.quantity, receivedQuantity: line.receivedQuantity, snapshotSku: line.snapshotSku, snapshotTitle: line.snapshotTitle }))}
            fromStoreName={transfer.fromStore.name}
            toStoreName={transfer.toStore.name}
            canSend={canSend}
            canReceive={canReceive}
          />
          </>
        }
      />

      <div className="grid gap-4 lg:grid-cols-[1fr_320px]">
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Items</CardTitle>
          </CardHeader>
          <CardContent className="p-0">
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow className="bg-muted/40 hover:bg-muted/40">
                    <TableHead className="pl-6">Item</TableHead>
                    <TableHead className="text-right">Sent</TableHead>
                    <TableHead className="text-right">Received</TableHead>
                    <TableHead className="pr-6 text-right">Available at origin</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {transfer.lines.map((line) => {
                    const availability = sendingAvailability.find((balance) => balance.stockItemId === line.stockItemId);
                    const short = transfer.status === 'RECEIVED' && line.receivedQuantity < line.quantity;
                    return (
                      <TableRow key={line.id}>
                        <TableCell className="pl-6">
                          <p className="text-sm font-medium">{line.snapshotTitle}</p>
                          <p className="font-mono text-xs text-muted-foreground">
                            {line.snapshotSku}
                            {line.snapshotVariantLabel ? ` · ${line.snapshotVariantLabel}` : ''}
                          </p>
                        </TableCell>
                        <TableCell className="text-right tabular-nums">{line.quantity}</TableCell>
                        <TableCell className={`text-right tabular-nums ${short ? 'font-medium text-destructive' : ''}`}>
                          {transfer.status === 'RECEIVED' ? line.receivedQuantity : '—'}
                          {short ? <span className="ml-1 text-[11px]">short {line.quantity - line.receivedQuantity}</span> : null}
                        </TableCell>
                        <TableCell className="pr-6 text-right tabular-nums text-muted-foreground">
                          {availability ? Math.max(0, availability.onHand - availability.reserved) : '—'}
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
          </CardContent>
        </Card>

        <div className="space-y-4">
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Progress</CardTitle>
            </CardHeader>
            <CardContent className="space-y-2 text-sm">
              <Row label="Units sent" value={String(totalSent)} />
              <Row label="Units received" value={transfer.status === 'RECEIVED' ? String(totalReceived) : '—'} />
              {transfer.status === 'RECEIVED' && totalReceived < totalSent ? (
                <p className="text-xs font-medium text-destructive">{totalSent - totalReceived} unit(s) never arrived.</p>
              ) : null}
              <Row label="Created" value={formatDateTime(transfer.createdAt)} />
              <Row label="By" value={transfer.createdByName ?? '—'} />
              {transfer.sentAt ? <Row label="Sent" value={formatDateTime(transfer.sentAt)} /> : null}
              {transfer.receivedAt ? <Row label="Received" value={formatDateTime(transfer.receivedAt)} /> : null}
              {transfer.receivedByName ? <Row label="Received by" value={transfer.receivedByName} /> : null}
              {transfer.cancelledAt ? <Row label="Cancelled" value={formatDateTime(transfer.cancelledAt)} /> : null}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">Notes</CardTitle>
            </CardHeader>
            <CardContent className="space-y-2 text-xs text-muted-foreground">
              {transfer.note ? <p className="rounded bg-muted/40 p-2 text-foreground">{transfer.note}</p> : <p>No note on this transfer.</p>}
              {transfer.sendNote ? <p>Send: {transfer.sendNote}</p> : null}
              {transfer.receiveNote ? <p>Receive: {transfer.receiveNote}</p> : null}
              {transfer.cancelReason ? <p className="text-destructive">Cancelled: {transfer.cancelReason}</p> : null}
              <p className="flex items-center gap-1 pt-1">
                <Truck className="size-3" /> Stock is only in one place at a time: origin until sent, in transit until received.
              </p>
            </CardContent>
          </Card>

          <Link href="/transfers" className="text-xs underline">
            Back to all transfers
          </Link>
        </div>
      </div>
    </div>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-between gap-2">
      <span className="text-muted-foreground">{label}</span>
      <span className="font-medium tabular-nums">{value}</span>
    </div>
  );
}
