'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { Undo2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { correctReceiptAction } from '@/features/purchases/actions';

/**
 * Receipt correction (policy §3.5).
 *
 * Units that were received but did not stay (sent back, or a data-entry
 * mistake) go back On hand → In air, so the line is pending again. The ledger
 * refuses a correction larger than what is actually on the shelf.
 */
export function ReceiptCorrectionForm({
  purchaseId,
  lines,
}: {
  purchaseId: string;
  lines: Array<{ id: string; sku: string; title: string; receivedQuantity: number; onHand: number }>;
}) {
  const router = useRouter();
  const [open, setOpen] = React.useState(false);
  const [reason, setReason] = React.useState('');
  const [values, setValues] = React.useState<Record<string, string>>({});
  const [pending, startTransition] = React.useTransition();

  const correctable = lines.filter((line) => line.receivedQuantity > 0);
  const changes = correctable
    .map((line) => ({ purchaseLineId: line.id, quantity: Number(values[line.id] ?? 0) }))
    .filter((line) => Number.isFinite(line.quantity) && line.quantity > 0);

  if (correctable.length === 0) return null;
  if (!open) {
    return (
      <Button variant="ghost" size="sm" onClick={() => setOpen(true)}>
        <Undo2 className="size-4" /> Correct a receipt
      </Button>
    );
  }

  return (
    <div className="w-full space-y-3 rounded-lg border bg-muted/20 p-4">
      <div>
        <p className="text-sm font-medium">Correct a receipt</p>
        <p className="text-xs text-muted-foreground">
          Move received units back to In air so they are pending again. They must still be On hand at this store.
        </p>
      </div>
      <div className="space-y-2">
        {correctable.map((line) => (
          <div key={line.id} className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="truncate text-sm">{line.title}</p>
              <p className="text-xs text-muted-foreground">
                {line.sku} · received {line.receivedQuantity} · on hand {line.onHand}
              </p>
            </div>
            <Input
              type="number"
              inputMode="numeric"
              min={0}
              max={Math.min(line.receivedQuantity, line.onHand)}
              className="w-24"
              placeholder="0"
              value={values[line.id] ?? ''}
              onChange={(event) => setValues((current) => ({ ...current, [line.id]: event.target.value }))}
            />
          </div>
        ))}
      </div>
      <div className="space-y-1">
        <Label htmlFor="correction-reason">Reason</Label>
        <Input
          id="correction-reason"
          value={reason}
          onChange={(event) => setReason(event.target.value)}
          placeholder="e.g. two pairs went back to the supplier"
        />
      </div>
      <div className="flex justify-end gap-2">
        <Button variant="ghost" size="sm" onClick={() => setOpen(false)} disabled={pending}>
          Cancel
        </Button>
        <Button
          size="sm"
          disabled={pending || changes.length === 0 || reason.trim().length < 5}
          onClick={() =>
            startTransition(async () => {
              const result = await correctReceiptAction({
                purchaseId,
                reason: reason.trim(),
                lines: changes,
                idempotencyKey: `correct-${purchaseId}-${Date.now()}`,
              });
              if (result.ok) {
                toast.success(`Receipt corrected · ${result.data.total} unit(s) back In air.`);
                setValues({});
                setReason('');
                setOpen(false);
                router.refresh();
              } else {
                toast.error(result.error);
              }
            })
          }
        >
          Correct receipt
        </Button>
      </div>
    </div>
  );
}
