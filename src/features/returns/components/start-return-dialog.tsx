'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { RotateCcw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { createReturnAction, splitLineForReturnAction } from '@/features/returns/actions';

export type ReturnableLine = {
  id: string;
  productTitle: string;
  variantLabel: string | null;
  sku: string;
  /** Units that are Dispatched or Delivered and not already returned/exchanged. */
  returnable: number;
  quantity: number;
};

const REASONS = [
  ['CUSTOMER_REJECTED', 'Customer rejected'],
  ['WRONG_SIZE', 'Wrong size'],
  ['DEFECTIVE', 'Defective'],
  ['WRONG_ITEM', 'Wrong item'],
  ['COURIER_RETURN', 'Courier return or not received'],
  ['OTHER', 'Other'],
] as const;

/**
 * Start a return (spec 9.1).
 *
 * Lists the eligible lines with a checkbox and a quantity stepper, defaulting to
 * the full quantity. Returning less than the line splits it (9.2) so the kept
 * units stay Delivered — the dialog says so before anything happens.
 *
 * The reason is required and "Other" needs a note: a return that says nothing is
 * a return nobody can act on later.
 */
export function StartReturnDialog({
  orderId,
  orderCode,
  lines,
  /** Order-level entry point: every line starts checked. */
  wholeOrder = false,
  trigger,
}: {
  orderId: string;
  orderCode: string;
  lines: ReturnableLine[];
  wholeOrder?: boolean;
  trigger: React.ReactNode;
}) {
  const router = useRouter();
  const eligible = lines.filter((line) => line.returnable > 0);
  const [open, setOpen] = React.useState(false);
  const [pending, startTransition] = React.useTransition();
  const [checked, setChecked] = React.useState<Record<string, boolean>>({});
  const [quantities, setQuantities] = React.useState<Record<string, number>>({});
  const [reasonKind, setReasonKind] = React.useState<string>('CUSTOMER_REJECTED');
  const [note, setNote] = React.useState('');
  const [errors, setErrors] = React.useState<Record<string, string>>({});

  const openDialog = () => {
    const initialChecked: Record<string, boolean> = {};
    const initialQuantities: Record<string, number> = {};
    for (const line of eligible) {
      initialChecked[line.id] = wholeOrder;
      initialQuantities[line.id] = line.returnable;
    }
    setChecked(initialChecked);
    setQuantities(initialQuantities);
    setReasonKind('CUSTOMER_REJECTED');
    setNote('');
    setErrors({});
    setOpen(true);
  };

  const selected = eligible.filter((line) => checked[line.id] && (quantities[line.id] ?? 0) > 0);
  const units = selected.reduce((total, line) => total + (quantities[line.id] ?? 0), 0);
  const needsNote = reasonKind === 'OTHER' && note.trim().length === 0;

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    if (selected.length === 0) return setErrors({ lines: 'Pick at least one item and a quantity.' });
    if (needsNote) return setErrors({ note: 'Explain the reason when you choose Other.' });

    startTransition(async () => {
      // A partial quantity cannot stay on a Delivered line, so the line is split
      // first and the returned units get their own line to move.
      const lineIds: Array<{ orderLineId: string; quantity: number }> = [];
      for (const line of selected) {
        const quantity = Math.min(quantities[line.id] ?? 0, line.returnable);
        if (quantity < line.quantity) {
          const split = await splitLineForReturnAction({ orderId, orderLineId: line.id, quantity });
          if (!split.ok) {
            toast.error(split.error);
            return;
          }
          lineIds.push({ orderLineId: split.data.splitLineId ?? line.id, quantity });
        } else {
          lineIds.push({ orderLineId: line.id, quantity });
        }
      }

      const result = await createReturnAction({
        orderId,
        lines: lineIds.map((line) => ({ ...line, damagedQuantity: 0 })),
        reasonKind,
        note: note.trim() || null,
        // Spec 9.3: goods arrive later; the clerk marks them returned then.
        receiveNow: false,
      });
      if (result.ok) {
        toast.success(
          wholeOrder
            ? `${units} unit(s) moved to Return Processing. Mark them returned when the parcel arrives.`
            : `Return started for ${units} unit(s).`,
        );
        setOpen(false);
        router.refresh();
      } else {
        toast.error(result.error);
      }
    });
  };

  return (
    <>
      <span onClick={openDialog} className="contents">
        {trigger}
      </span>
      <Dialog open={open} onOpenChange={(next) => { if (!next) setOpen(false); }}>
        {/* @mobile-ok short dialog: a handful of controls, readable at phone width */}
        <DialogContent className="sm:max-w-xl">
          <form onSubmit={submit}>
            <DialogHeader>
              <DialogTitle>Start a return from {orderCode}</DialogTitle>
              <DialogDescription>
                Pick what is coming back. Returned units move to Return Processing; the parcel is marked returned when it physically arrives.
              </DialogDescription>
            </DialogHeader>

            <div className="max-h-[55vh] space-y-3 overflow-y-auto py-4">
              {eligible.length === 0 ? (
                <p className="rounded-md border p-3 text-center text-xs text-muted-foreground">
                  No line is dispatched or delivered, so nothing can be returned yet.
                </p>
              ) : (
                <div className="space-y-1.5">
                  {eligible.map((line) => {
                    const quantity = quantities[line.id] ?? 0;
                    const maxed = quantity >= line.returnable && line.returnable < line.quantity;
                    return (
                      <div key={line.id} className="rounded-md border p-2">
                        <div className="flex items-center gap-2">
                          <input
                            type="checkbox"
                            aria-label={`Return ${line.productTitle}`}
                            className="size-4 accent-primary"
                            checked={Boolean(checked[line.id])}
                            onChange={(event) => setChecked((current) => ({ ...current, [line.id]: event.target.checked }))}
                          />
                          <div className="min-w-0 flex-1">
                            <p className="truncate text-sm font-medium">
                              {line.productTitle}
                              {line.variantLabel ? <span className="text-muted-foreground"> · {line.variantLabel}</span> : null}
                            </p>
                            <p className="text-[11px] text-muted-foreground">
                              <span className="font-mono">{line.sku}</span> · available {line.returnable} of {line.quantity}
                            </p>
                          </div>
                          <div className="flex items-center gap-1">
                            <Button
                              type="button"
                              size="icon"
                              variant="outline"
                              className="size-7"
                              aria-label={`Fewer units of ${line.productTitle}`}
                              onClick={() => setQuantities((current) => ({ ...current, [line.id]: Math.max(0, (current[line.id] ?? 0) - 1) }))}
                            >
                              −
                            </Button>
                            <Input
                              aria-label={`Quantity to return of ${line.productTitle}`}
                              type="number"
                              min={0}
                              max={line.returnable}
                              value={quantity}
                              onChange={(event) =>
                                setQuantities((current) => ({
                                  ...current,
                                  [line.id]: Math.max(0, Math.min(line.returnable, Number(event.target.value) || 0)),
                                }))
                              }
                              className="w-16 text-center"
                            />
                            <Button
                              type="button"
                              size="icon"
                              variant="outline"
                              className="size-7"
                              aria-label={`More units of ${line.productTitle}`}
                              onClick={() => setQuantities((current) => ({ ...current, [line.id]: Math.min(line.returnable, (current[line.id] ?? 0) + 1) }))}
                            >
                              +
                            </Button>
                          </div>
                        </div>
                        {maxed && checked[line.id] ? (
                          <p className="mt-1.5 rounded bg-warning/10 px-2 py-1 text-[11px] text-warning-foreground dark:text-warning">
                            This line will be split: {line.quantity - quantity} unit(s) stay Delivered and {quantity} unit(s) move to Return Processing.
                          </p>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              )}

              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label>
                    Reason <span className="text-destructive">*</span>
                  </Label>
                  <Select value={reasonKind} onValueChange={setReasonKind}>
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {REASONS.map(([value, label]) => (
                        <SelectItem key={value} value={value}>
                          {label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="return-note">
                    Note {reasonKind === 'OTHER' ? <span className="text-destructive">*</span> : <span className="text-muted-foreground">(optional)</span>}
                  </Label>
                  <Textarea
                    id="return-note"
                    value={note}
                    onChange={(event) => setNote(event.target.value)}
                    rows={2}
                    maxLength={500}
                    placeholder={reasonKind === 'OTHER' ? 'What happened?' : 'Anything the inspector should know'}
                  />
                </div>
              </div>

              {errors.lines ? <p className="text-xs text-destructive">{errors.lines}</p> : null}
              {errors.note ? <p className="text-xs text-destructive">{errors.note}</p> : null}
              <p className="text-[11px] text-muted-foreground">{units} unit(s) selected.</p>
            </div>

            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setOpen(false)} disabled={pending}>
                Cancel
              </Button>
              <Button type="submit" loading={pending} disabled={units === 0 || needsNote}>
                <RotateCcw className="size-4" /> Start return
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
