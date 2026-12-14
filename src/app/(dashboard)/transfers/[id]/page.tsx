import type { Metadata } from 'next';
import Link from 'next/link';
import { ArrowRight, RotateCcw } from 'lucide-react';
import { requirePermission } from '@/lib/auth/session';
import { PageHeader } from '@/components/shared/page-header';
import { StatusBadge } from '@/components/shared/status-badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { TransferActions } from '@/features/inventory/components/transfer-actions';
import { getTransferDetail, transferAvailability } from '@/features/inventory/transfers';
import { formatDateTime } from '@/lib/dates';
import { loadOr404 } from '@/lib/not-found';

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const { id } = await params;
  const transfer = await requirePermission('inventory.transfer.view')
    .then((user) => getTransferDetail(user, id))
    .catch(() => null);
  return { title: transfer?.code ?? 'Transfer' };
}

export default async function TransferDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requirePermission('inventory.transfer.view');
  const { id } = await params;
  const transfer = await loadOr404(() => getTransferDetail(user, id));
  // How much is left at the origin after this transfer posted.
  const availability =
    transfer.status === 'POSTED' ? await transferAvailability(transfer.id, transfer.fromStoreId) : [];
  const totalUnits = transfer.lines.reduce((sum, line) => sum + line.quantity, 0);

  return (
    <div className="space-y-5">
      <PageHeader
        title={transfer.code}
        description={
          <span className="flex flex-wrap items-center gap-2 text-sm">
            <StatusBadge status={transfer.status} />
            <span className="text-muted-foreground">{transfer.fromStore.name}</span>
            <ArrowRight className="size-3.5" aria-hidden />
            <span className="text-muted-foreground">{transfer.toStore.name}</span>
          </span>
        }
        breadcrumbs={[{ label: 'Transfers', href: '/transfers' }, { label: transfer.code }]}
        actions={
          <TransferActions
            transferId={transfer.id}
            code={transfer.code}
            status={transfer.status}
            fromStoreName={transfer.fromStore.name}
            toStoreName={transfer.toStore.name}
          />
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
                    <TableHead className="text-right">Moved</TableHead>
                    <TableHead className="pr-6 text-right">Left at origin</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {transfer.lines.map((line) => {
                    const remains = availability.find((entry) => entry.variantId === line.variantId)?.available;
                    return (
                      <TableRow key={line.id}>
                        <TableCell className="pl-6">
                          <Link href={`/inventory/variants/${line.variantId}/movements`} className="text-sm font-medium hover:underline">
                            {line.snapshotTitle}
                          </Link>
                          <p className="font-mono text-xs text-muted-foreground">
                            {line.snapshotSku}
                            {line.snapshotVariantLabel ? ` · ${line.snapshotVariantLabel}` : ''}
                          </p>
                        </TableCell>
                        <TableCell className="text-right tabular-nums">{line.quantity}</TableCell>
                        <TableCell className="pr-6 text-right tabular-nums text-muted-foreground">
                          {remains === undefined ? '—' : Math.max(0, remains)}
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
              <CardTitle className="text-base">Details</CardTitle>
            </CardHeader>
            <CardContent className="space-y-2 text-sm">
              <Row label="Units moved" value={String(totalUnits)} />
              <Row label="Lines" value={String(transfer.lines.length)} />
              <Row label="Transfer date" value={formatDateTime(transfer.transferDate)} />
              <Row label="Recorded" value={formatDateTime(transfer.createdAt)} />
              <Row label="By" value={transfer.createdByName ?? '—'} />
            </CardContent>
          </Card>

          {transfer.status === 'REVERSED' ? (
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-1.5 text-base">
                  <RotateCcw className="size-4" /> Reversed
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-2 text-sm">
                <Row label="When" value={transfer.reversedAt ? formatDateTime(transfer.reversedAt) : '—'} />
                <Row label="By" value={transfer.reversedByName ?? '—'} />
                {transfer.reversalReason ? <p className="rounded bg-destructive/5 p-2 text-xs text-destructive">{transfer.reversalReason}</p> : null}
              </CardContent>
            </Card>
          ) : null}

          <Card>
            <CardHeader>
              <CardTitle className="text-base">Notes</CardTitle>
            </CardHeader>
            <CardContent className="space-y-2 text-xs text-muted-foreground">
              {transfer.note ? <p className="rounded bg-muted/40 p-2 text-foreground">{transfer.note}</p> : <p>No note on this transfer.</p>}
              <p>Posting moves stock in one step: it leaves the sending store and arrives at the destination together. Reversing puts it back.</p>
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
