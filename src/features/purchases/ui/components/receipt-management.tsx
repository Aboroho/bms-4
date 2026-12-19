'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { Pencil, Save, Trash2, X } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { ConfirmDialog } from '@/components/shared/confirm-dialog';
import { deletePurchaseReceiptAction, editPurchaseReceiptAction } from '@/features/purchases/server/actions';

type ReceiptPurchaseLine = {
  id: string;
  sku: string;
  title: string;
  orderedQuantity: number;
  receivedQuantity: number;
  lostQuantity: number;
  unitCost: string | null;
};

type ReceiptItem = {
  purchaseLineId: string;
  quantity: number;
  unitCost: string;
  isExtraReceived: boolean;
  deletedAt: Date | null;
};

export function ReceiptItemEditor({
  purchaseId,
  receiptId,
  receiptCode,
  purchaseLines,
  receiptItems,
  showCosts,
}: {
  purchaseId: string;
  receiptId: string;
  receiptCode: string;
  purchaseLines: ReceiptPurchaseLine[];
  receiptItems: ReceiptItem[];
  showCosts: boolean;
}) {
  const router = useRouter();
  const [open, setOpen] = React.useState(false);
  const [pending, startTransition] = React.useTransition();
  const [reason, setReason] = React.useState('');
  const [error, setError] = React.useState<string | null>(null);
  const activeItems = receiptItems.filter((line) => !line.deletedAt && !line.isExtraReceived);
  const existingByLine = React.useMemo(() => new Map(activeItems.map((line) => [line.purchaseLineId, line])), [activeItems]);
  const historyByLine = React.useMemo(
    () => new Map(receiptItems.filter((line) => !line.isExtraReceived).map((line) => [line.purchaseLineId, line])),
    [receiptItems],
  );
  const createInitialValues = React.useCallback(
    () => Object.fromEntries(purchaseLines.map((line) => {
      const existing = existingByLine.get(line.id);
      const historical = historyByLine.get(line.id);
      return [line.id, {
        quantity: existing ? String(existing.quantity) : '0',
        unitCost: historical?.unitCost ?? line.unitCost ?? '',
      }];
    })),
    [purchaseLines, existingByLine, historyByLine],
  );
  const [values, setValues] = React.useState<Record<string, { quantity: string; unitCost: string }>>(createInitialValues);

  if (receiptItems.some((line) => line.isExtraReceived)) return null;
  if (!open) {
    return (
      <Button variant="ghost" size="sm" onClick={() => { setValues(createInitialValues()); setError(null); setOpen(true); }}>
        <Pencil className="size-4" /> Edit items
      </Button>
    );
  }

  const submit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError(null);
    if (reason.trim().length < 5) {
      setError('Describe the reason (at least 5 characters).');
      return;
    }
    const invalidLine = purchaseLines.find((line) => {
      const rawQuantity = values[line.id]?.quantity ?? '0';
      const quantity = Number(rawQuantity);
      return rawQuantity.trim() === '' || !Number.isInteger(quantity) || quantity < 0 || quantity > 100000;
    });
    if (invalidLine) {
      setError(`Enter a whole quantity from 0 to 100000 for ${invalidLine.sku}.`);
      return;
    }
    const lines = purchaseLines
      .map((line) => {
        const entry = values[line.id] ?? { quantity: '0', unitCost: line.unitCost ?? '' };
        const quantity = Number(entry.quantity);
        return quantity > 0
          ? {
              purchaseLineId: line.id,
              quantity,
              ...(!historyByLine.has(line.id) && showCosts && entry.unitCost !== '' ? { unitCost: entry.unitCost } : {}),
            }
          : null;
      })
      .filter((line): line is NonNullable<typeof line> => line !== null);
    if (lines.length === 0) {
      setError('Keep at least one item. Use Remove receipt to remove the whole receipt.');
      return;
    }

    startTransition(async () => {
      const result = await editPurchaseReceiptAction({
        purchaseId,
        receiptId,
        reason: reason.trim(),
        lines,
        idempotencyKey: `receipt-edit-${receiptId}-${Date.now()}`,
      });
      if (result.ok) {
        toast.success(`Receipt ${receiptCode} updated · ${result.data.changedLines} item(s) changed.`);
        setOpen(false);
        setReason('');
        router.refresh();
      } else {
        setError(result.error);
      }
    });
  };

  return (
    <form onSubmit={submit} className="space-y-3 border-t bg-muted/20 p-3">
      <p className="text-xs text-muted-foreground">
        Set an item to zero to remove it from this receipt. Added quantities cannot exceed the purchase line&apos;s Pending amount. Existing receipt costs are historical.
      </p>
      <div className="space-y-2">
        {purchaseLines.map((line) => {
          const entry = values[line.id] ?? { quantity: '0', unitCost: line.unitCost ?? '' };
          const existing = existingByLine.get(line.id);
          const historical = historyByLine.get(line.id);
          const pendingQuantity = line.orderedQuantity - line.receivedQuantity - line.lostQuantity;
          const max = (existing?.quantity ?? 0) + Math.max(0, pendingQuantity);
          return (
            <div key={line.id} className="grid gap-2 rounded-md border bg-background p-2 sm:grid-cols-[minmax(0,1fr)_7rem_9rem] sm:items-center">
              <div className="min-w-0">
                <p className="truncate text-sm">{line.title}</p>
                <p className="font-mono text-xs text-muted-foreground">{line.sku} · received {line.receivedQuantity} · pending {pendingQuantity}</p>
              </div>
              <div className="space-y-1">
                <Label className="text-xs" htmlFor={`receipt-qty-${receiptId}-${line.id}`}>Quantity</Label>
                <Input
                  id={`receipt-qty-${receiptId}-${line.id}`}
                  type="number"
                  min={0}
                  max={max}
                  step={1}
                  value={entry.quantity}
                  disabled={pending}
                  onChange={(event) => setValues((current) => ({
                    ...current,
                    [line.id]: { ...entry, quantity: event.target.value },
                  }))}
                />
              </div>
              {showCosts ? (
                <div className="space-y-1">
                  <Label className="text-xs" htmlFor={`receipt-cost-${receiptId}-${line.id}`}>Unit cost</Label>
                  <Input
                    id={`receipt-cost-${receiptId}-${line.id}`}
                    value={entry.unitCost}
                    disabled={pending || Boolean(historical)}
                    onChange={(event) => setValues((current) => ({
                      ...current,
                      [line.id]: { ...entry, unitCost: event.target.value },
                    }))}
                    placeholder="0.00"
                  />
                </div>
              ) : null}
            </div>
          );
        })}
      </div>
      <div className="space-y-1">
        <Label htmlFor={`receipt-edit-reason-${receiptId}`}>Reason</Label>
        <Input
          id={`receipt-edit-reason-${receiptId}`}
          value={reason}
          maxLength={500}
          disabled={pending}
          onChange={(event) => setReason(event.target.value)}
          placeholder="e.g. corrected the shipment count"
        />
      </div>
      {error ? <p className="text-sm text-destructive">{error}</p> : null}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" size="sm" disabled={pending} onClick={() => { setOpen(false); setError(null); }}>
          <X className="size-4" /> Close
        </Button>
        <Button type="submit" size="sm" disabled={pending || reason.trim().length < 5}>
          <Save className="size-4" /> Save items
        </Button>
      </div>
    </form>
  );
}

export function DeleteReceiptButton({
  purchaseId,
  receiptId,
  receiptCode,
}: {
  purchaseId: string;
  receiptId: string;
  receiptCode: string;
}) {
  const router = useRouter();
  const [open, setOpen] = React.useState(false);
  const [pending, startTransition] = React.useTransition();

  return (
    <>
      <Button variant="ghost" size="sm" className="text-destructive hover:text-destructive" onClick={() => setOpen(true)}>
        <Trash2 className="size-4" /> Remove receipt
      </Button>
      <ConfirmDialog
        open={open}
        onOpenChange={setOpen}
        title={`Remove ${receiptCode}?`}
        description="This keeps the receipt and its movement history, but removes it from active received quantities. Its active stock quantities will be reversed."
        effects={<p className="text-xs">The action fails without changing anything if the store no longer has enough Available stock to reverse this receipt.</p>}
        confirmLabel="Remove receipt"
        requireReason
        reasonLabel="Reason for removal"
        loading={pending}
        onConfirm={(reason) =>
          startTransition(async () => {
            const result = await deletePurchaseReceiptAction({
              purchaseId,
              receiptId,
              reason,
              idempotencyKey: `receipt-delete-${receiptId}-${Date.now()}`,
            });
            if (result.ok) {
              toast.success(result.data.alreadyDeleted ? 'Receipt was already removed.' : `Receipt ${receiptCode} removed.`);
              setOpen(false);
              router.refresh();
            } else {
              toast.error(result.error);
            }
          })
        }
      />
    </>
  );
}
