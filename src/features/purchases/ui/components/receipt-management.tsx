'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { BadgeCheck, Pencil, Save, Trash2, X } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { ConfirmDialog } from '@/components/shared/confirm-dialog';
import { confirmPurchaseReceiptAction, deletePurchaseReceiptAction, editPurchaseReceiptAction } from '@/features/purchases/server/actions';

type ReceiptPurchaseLine = {
  id: string;
  sku: string;
  title: string;
  orderedQuantity: number;
  receivedQuantity: number;
  lostQuantity: number;
  /** Units this line already has on active draft receipts. */
  draftReservedQuantity: number;
  /** ordered − confirmed received − lost − draft-reserved, from the server. */
  receivableQuantity: number;
  /** The purchase-order cost snapshot when the line carries one (fixed). */
  unitCost: string | null;
};

type ReceiptItem = {
  purchaseLineId: string;
  quantity: number;
  unitCost: string;
  isExtraReceived: boolean;
  deletedAt: Date | null;
};

/**
 * Edits one DRAFT receipt's items. Quantities are validated against the same
 * available-to-draft quantity the server enforces, and a line's unit cost is
 * editable only when the purchase line carries no purchase-order cost.
 */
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
      return [line.id, {
        quantity: existing ? String(existing.quantity) : '0',
        unitCost: existing?.unitCost || (line.unitCost ?? ''),
      }];
    })),
    [purchaseLines, existingByLine],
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
        const onDraft = historyByLine.has(line.id);
        // A line without a purchase-order cost may carry a cost; a line with
        // one sends nothing — the stored purchase-order cost always wins.
        const costAllowed = !onDraft && showCosts && line.unitCost === null && entry.unitCost !== '';
        return quantity > 0
          ? {
              purchaseLineId: line.id,
              quantity,
              ...(costAllowed ? { unitCost: entry.unitCost } : {}),
            }
          : null;
      })
      .filter((line): line is NonNullable<typeof line> => line !== null);
    if (lines.length === 0) {
      setError('Keep at least one item. Use Remove draft to remove the whole receipt.');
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
        toast.success(`Draft ${receiptCode} updated · ${result.data.changedLines} item(s) changed.`);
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
        This receipt is still a draft — editing it moves no stock. Set an item to zero to remove it from the draft.
        Added quantities cannot exceed what is still receivable on the purchase line (other drafts count too). Items
        with a purchase-order cost keep that cost.
      </p>
      <div className="space-y-2">
        {purchaseLines.map((line) => {
          const entry = values[line.id] ?? { quantity: '0', unitCost: line.unitCost ?? '' };
          const existing = existingByLine.get(line.id);
          // Available to this draft = the purchase's receivable quantity plus
          // whatever this draft already reserves on the line.
          const max = (existing?.quantity ?? 0) + Math.max(0, line.receivableQuantity);
          return (
            <div key={line.id} className="grid gap-2 rounded-md border bg-background p-2 sm:grid-cols-[minmax(0,1fr)_7rem_9rem] sm:items-center">
              <div className="min-w-0">
                <p className="truncate text-sm">{line.title}</p>
                <p className="font-mono text-xs text-muted-foreground">
                  {line.sku} · confirmed {line.receivedQuantity} · receivable {line.receivableQuantity}
                  {line.draftReservedQuantity > 0 ? ` · in draft ${line.draftReservedQuantity}` : ''}
                </p>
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
                  <Label className="text-xs" htmlFor={`receipt-cost-${receiptId}-${line.id}`}>
                    {line.unitCost !== null ? 'Unit cost (PO)' : 'Unit cost'}
                  </Label>
                  <Input
                    id={`receipt-cost-${receiptId}-${line.id}`}
                    value={entry.unitCost}
                    disabled={pending || line.unitCost !== null}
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

/** Deletes a DRAFT receipt: no stock has moved, so nothing is reversed. */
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
        <Trash2 className="size-4" /> Remove draft
      </Button>
      <ConfirmDialog
        open={open}
        onOpenChange={setOpen}
        title={`Remove draft ${receiptCode}?`}
        description="The draft receipt is kept as audit history but removed from this purchase. It never moved stock, so no balance changes and no quantity is reversed. The purchase keeps its receipt history and cannot be cancelled afterwards."
        effects={<p className="text-xs">Receiving the units later means creating a fresh draft.</p>}
        confirmLabel="Remove draft"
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
              toast.success(result.data.alreadyDeleted ? 'Receipt was already removed.' : `Draft ${receiptCode} removed.`);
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

/**
 * Stage 2: confirms a DRAFT receipt. Confirmation posts the receipt's
 * inventory movements (In air → Available, or Null → Available for extra
 * received), increments the received quantities and makes the receipt
 * immutable. The action is refused server-side for anything that is not an
 * active draft of an open purchase.
 */
export function ConfirmReceiptButton({
  purchaseId,
  receiptId,
  receiptCode,
  unitCount,
  hasExtra,
}: {
  purchaseId: string;
  receiptId: string;
  receiptCode: string;
  unitCount: number;
  hasExtra: boolean;
}) {
  const router = useRouter();
  const [open, setOpen] = React.useState(false);
  const [pending, startTransition] = React.useTransition();

  return (
    <>
      <Button variant="outline" size="sm" onClick={() => setOpen(true)}>
        <BadgeCheck className="size-4" /> Confirm receipt
      </Button>
      <ConfirmDialog
        open={open}
        onOpenChange={setOpen}
        title={`Confirm ${receiptCode}?`}
        description={`Confirms the ${unitCount} received unit(s) on this receipt and makes them immutable.`}
        effects={
          <ul className="list-disc space-y-1 pl-4 text-xs">
            <li>{hasExtra ? 'Extra units move from Null into Available.' : 'Units move from In air into Available stock.'}</li>
            <li>The purchase line&rsquo;s received quantities increase now.</li>
            <li>The receipt becomes immutable — no edits or deletion afterwards.</li>
          </ul>
        }
        confirmLabel="Confirm receipt"
        cancelLabel="Keep as draft"
        tone="default"
        loading={pending}
        onConfirm={() =>
          startTransition(async () => {
            const result = await confirmPurchaseReceiptAction({
              purchaseId,
              receiptId,
              idempotencyKey: `receipt-confirm-${receiptId}-${Date.now()}`,
            });
            if (result.ok) {
              toast.success(`Receipt ${result.data.code} confirmed · stock updated.`);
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
