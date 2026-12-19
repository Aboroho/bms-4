import type { Metadata } from 'next';
import Link from 'next/link';
import { ArrowRight, Undo2 } from 'lucide-react';
import { requirePermission } from '@/lib/auth/session';
import { PageHeader } from '@/components/shared/page-header';
import { StatusBadge } from '@/components/shared/status-badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { TransferActions } from '@/features/inventory/ui/components//transfer-actions';
import { getTransferDetail } from '@/features/inventory/application/transfers';
import { formatDateTime } from '@/lib/dates';
import { loadOr404 } from '@/lib/not-found';

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const { id } = await params;
  const transfer = await getTransferDetail(id).catch(() => null);
  return { title: transfer?.code ?? 'Transfer' };
}

export default async function TransferDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requirePermission('transfers.view');
  const { id } = await params;
  const transfer = await loadOr404(() => getTransferDetail(id));
  const canReverse = user.isAdministrator || user.permissions.has('transfers.reverse');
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
            canReverse={canReverse}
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
                    <TableHead className="text-right">Units moved</TableHead>
                    <TableHead className="pr-6 text-right">Snapshot SKU</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {transfer.lines.map((line) => (
                    <TableRow key={line.id}>
                      <TableCell className="pl-6">
                        <p className="text-sm font-medium">{line.snapshotTitle}</p>
                        <p className="font-mono text-xs text-muted-foreground">
                          {line.snapshotSku}
                          {line.snapshotVariantLabel ? ` · ${line.snapshotVariantLabel}` : ''}
                        </p>
                      </TableCell>
                      <TableCell className="text-right tabular-nums">{line.quantity}</TableCell>
                      <TableCell className="pr-6 text-right tabular-nums text-muted-foreground">{line.snapshotSku}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          </CardContent>
        </Card>

        <div className="space-y-4">
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Summary</CardTitle>
            </CardHeader>
            <CardContent className="space-y-2 text-sm">
              <Row label="Units" value={String(totalUnits)} />
              <Row label="Lines" value={String(transfer.lines.length)} />
              <Row label="From" value={transfer.fromStore.name} />
              <Row label="To" value={transfer.toStore.name} />
              <Row label="Moved on" value={formatDateTime(transfer.transferDate)} />
              {transfer.postedAt ? <Row label="Posted" value={formatDateTime(transfer.postedAt)} /> : null}
              {transfer.postedByName ? <Row label="Posted by" value={transfer.postedByName} /> : null}
              {transfer.reversedAt ? <Row label="Reversed" value={formatDateTime(transfer.reversedAt)} /> : null}
              {transfer.reversedByName ? <Row label="Reversed by" value={transfer.reversedByName} /> : null}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">Notes</CardTitle>
            </CardHeader>
            <CardContent className="space-y-2 text-xs text-muted-foreground">
              {transfer.note ? <p className="rounded bg-muted/40 p-2 text-foreground">{transfer.note}</p> : <p>No note on this transfer.</p>}
              {transfer.reversalReason ? <p className="text-destructive">Reversed: {transfer.reversalReason}</p> : null}
              <p className="flex items-center gap-1 pt-1">
                <Undo2 className="size-3" /> Stock moves immediately — it is never “in transit” between branches.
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
      <span className="text-right font-medium tabular-nums">{value}</span>
    </div>
  );
}
