'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { ArrowLeftRight, PackageCheck, Send, XCircle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { cancelTransferAction, receiveTransferAction, sendTransferAction } from '@/features/inventory/transfer-actions';
import type { TransferStatus } from '@prisma/client';

type Line = { id: string; quantity: number; receivedQuantity: number; snapshotSku: string; snapshotTitle: string };

/**
 * Lifecycle controls for a transfer. Sending and receiving are irreversible
 * stock events, so each one asks for confirmation and shows the business effect
 * before it runs: send removes stock from the origin, receive adds it at the
 * destination — possibly less than was sent, which is recorded as a shortfall.
 */
export function TransferActions({
  transferId,
  code,
  status,
  version,
  lines,
  fromStoreName,
  toStoreName,
  canSend,
  canReceive,
}: {
  transferId: string;
  code: string;
  status: TransferStatus;
  version: number;
  lines: Line[];
  fromStoreName: string;
  toStoreName: string;
  canSend: boolean;
  canReceive: boolean;
}) {
  const router = useRouter();
  const [mode, setMode] = React.useState<'send' | 'receive' | 'cancel' | null>(null);
  const [note, setNote] = React.useState('');
  const [reason, setReason] = React.useState('');
  const [received, setReceived] = React.useState<Record<string, number>>(() => Object.fromEntries(lines.map((line) => [line.id, line.quantity])));
  const [pending, startTransition] = React.useTransition();

  const close = () => {
    setMode(null);
    setNote('');
    setReason('');
  };

  const submit = () => {
    if (!mode) return;
    if (mode === 'cancel' && reason.trim().length < 5) {
      toast.error('Please give a reason (at least 5 characters).');
      return;
    }
    startTransition(async () => {
      const result =
        mode === 'send'
          ? await sendTransferAction({ transferId, expectedVersion: version, sendNote: note })
          : mode === 'receive'
            ? await receiveTransferAction({
                transferId,
                expectedVersion: version,
                receiveNote: note,
                lines: lines.map((line) => ({ lineId: line.id, receivedQuantity: Number(received[line.id] ?? line.quantity) })),
              })
            : await cancelTransferAction({ transferId, expectedVersion: version, reason });
      if (result.ok) {
        toast.success(mode === 'send' ? 'Transfer sent — stock left the sending store.' : mode === 'receive' ? 'Transfer received.' : 'Transfer cancelled.');
        close();
        router.refresh();
      } else {
        toast.error(result.fieldErrors ? Object.values(result.fieldErrors).flat()[0] ?? result.error : result.error);
      }
    });
  };

  const shortfallLines = lines.filter((line) => Number(received[line.id] ?? line.quantity) < line.quantity);

  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        {status === 'DRAFT' && canSend ? (
          <Button size="sm" onClick={() => setMode('send')}>
            <Send className="size-4" /> Send transfer
          </Button>
        ) : null}
        {status === 'IN_TRANSIT' && canReceive ? (
          <Button size="sm" onClick={() => setMode('receive')}>
            <PackageCheck className="size-4" /> Receive
          </Button>
        ) : null}
        {status !== 'RECEIVED' && status !== 'CANCELLED' ? (
          <Button size="sm" variant="destructive-outline" onClick={() => setMode('cancel')}>
            <XCircle className="size-4" /> Cancel
          </Button>
        ) : null}
      </div>

      <Dialog open={mode !== null} onOpenChange={(open) => { if (!open) close(); }}>
        {/* @mobile-ok short dialog: a handful of controls, readable at phone width */}
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>
              {mode === 'send' ? `Send ${code}` : mode === 'receive' ? `Receive ${code}` : `Cancel ${code}`}
            </DialogTitle>
            <DialogDescription>
              {mode === 'send'
                ? `Stock leaves ${fromStoreName} now and stays in transit until ${toStoreName} receives it.`
                : mode === 'receive'
                  ? `Confirm what physically arrived at ${toStoreName}. Shortfalls are recorded on the transfer; only received units enter stock.`
                  : 'A transfer in transit is returned to the sending store. Nothing else changes.'}
            </DialogDescription>
          </DialogHeader>

          {mode === 'receive' ? (
            <div className="max-h-64 space-y-2 overflow-y-auto rounded-md border p-2">
              {lines.map((line) => {
                const value = Number(received[line.id] ?? line.quantity);
                return (
                  <div key={line.id} className="flex items-center gap-3">
                    <div className="min-w-0 flex-1">
                      <p className="break-words text-sm">{line.snapshotTitle}</p>
                      <p className="font-mono text-[11px] text-muted-foreground">{line.snapshotSku}</p>
                    </div>
                    <span className="text-xs text-muted-foreground">sent {line.quantity}</span>
                    <Input
                      type="number"
                      min="0"
                      max={line.quantity}
                      value={received[line.id] ?? line.quantity}
                      onChange={(event) => setReceived((current) => ({ ...current, [line.id]: Number(event.target.value) }))}
                      className="w-20 tabular-nums"
                      aria-label={`Received quantity for ${line.snapshotSku}`}
                    />
                    {value < line.quantity ? <span className="text-[11px] font-medium text-destructive">short</span> : null}
                  </div>
                );
              })}
            </div>
          ) : null}

          {mode === 'cancel' ? (
            <div className="space-y-1.5">
              <Label htmlFor="cancel-reason">
                Reason <span className="text-destructive">*</span>
              </Label>
              <Textarea id="cancel-reason" value={reason} onChange={(event) => setReason(event.target.value)} rows={3} maxLength={500} placeholder="Why is this transfer being cancelled?" />
            </div>
          ) : (
            <div className="space-y-1.5">
              <Label htmlFor="transfer-note">{mode === 'send' ? 'Send note' : 'Receive note'} (optional)</Label>
              <Textarea id="transfer-note" value={note} onChange={(event) => setNote(event.target.value)} rows={2} maxLength={500} placeholder="Courier, vehicle or handler details" />
            </div>
          )}

          {mode === 'receive' && shortfallLines.length > 0 ? (
            <p className="rounded-md border border-destructive/40 bg-destructive/5 p-2 text-xs text-destructive">
              {shortfallLines.length} line(s) will be recorded as short — the missing units stay off stock and appear in the activity log.
            </p>
          ) : null}

          <DialogFooter>
            <Button variant="outline" onClick={close} disabled={pending}>
              Close
            </Button>
            <Button onClick={submit} loading={pending} variant={mode === 'cancel' ? 'destructive' : 'default'}>
              {mode === 'send' ? <ArrowLeftRight className="size-4" /> : null}
              {mode === 'send' ? 'Send and remove stock' : mode === 'receive' ? 'Confirm received' : 'Cancel transfer'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
