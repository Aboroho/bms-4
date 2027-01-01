'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { PackagePlus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { recordExtraReceivedAction } from '@/features/purchases/server/actions';

/**
 * Extra received (policy §3.3.2).
 *
 * The vendor sent more than ordered once everything arrived. The extra quantity
 * sits Next to the order rather than inside it, so it can be corrected up or
 * down at any time — including after the purchase is complete.
 */
export function ExtraReceivedForm({
  purchaseId,
  lines,
}: {
  purchaseId: string;
  lines: Array<{ id: string; sku: string; title: string; extraReceivedQuantity: number }>;
}) {
  const router = useRouter();
  const [open, setOpen] = React.useState(false);
  const [reason, setReason] = React.useState('');
  const [values, setValues] = React.useState<Record<string, string>>({});
  const [pending, startTransition] = React.useTransition();

  const changes = lines
    .map((line) => ({ purchaseLineId: line.id, quantity: Number(values[line.id] ?? 0) }))
    .filter((line) => Number.isFinite(line.quantity) && line.quantity !== 0);

  if (!open) {
    return (
      <Button variant="outline" size="sm" onClick={() => setOpen(true)}>
        <PackagePlus className="size-4" /> Extra received
      </Button>
    );
  }

  return (
    <div className="w-full space-y-3 rounded-lg border bg-muted/20 p-4">
      <div>
        <p className="text-sm font-medium">Record extra received</p>
        <p className="text-xs text-muted-foreground">
          A positive number creates a draft extra-received receipt — the stock enters Available once that receipt is
          confirmed. A negative number adjusts previously confirmed units through an append-only ledger correction;
          the confirmed receipts themselves are never changed. Extra received never changes the ordered quantity.
        </p>
      </div>
      <div className="space-y-2">
        {lines.map((line) => (
          <div key={line.id} className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="truncate text-sm">{line.title}</p>
              <p className="text-xs text-muted-foreground">
                {line.sku} · {line.extraReceivedQuantity} extra so far
              </p>
            </div>
            <Input
              type="number"
              inputMode="numeric"
              className="w-24"
              placeholder="+0"
              value={values[line.id] ?? ''}
              onChange={(event) => setValues((current) => ({ ...current, [line.id]: event.target.value }))}
            />
          </div>
        ))}
      </div>
      <div className="space-y-1">
        <Label htmlFor="extra-reason">Reason</Label>
        <Input
          id="extra-reason"
          value={reason}
          onChange={(event) => setReason(event.target.value)}
          placeholder="e.g. supplier shipped a spare carton"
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
              const result = await recordExtraReceivedAction({
                purchaseId,
                reason: reason.trim(),
                lines: changes,
                idempotencyKey: `extra-${purchaseId}-${Date.now()}`,
              });
              if (result.ok) {
                toast.success(
                  result.data.draftReceiptCode
                    ? `Extra-received draft ${result.data.draftReceiptCode} saved · confirm it to make the stock available.`
                    : `Extra received adjusted · ${result.data.total > 0 ? '+' : ''}${result.data.total} unit(s).`,
                );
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
          Save extra received
        </Button>
      </div>
    </div>
  );
}
