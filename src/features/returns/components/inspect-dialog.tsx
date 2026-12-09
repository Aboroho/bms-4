'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { ClipboardCheck } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { inspectReturnLinesAction } from '@/features/returns/actions';

export type PendingInspectionLine = {
  id: string;
  productTitle: string;
  variantLabel: string | null;
  sku: string;
  /** Units sitting in quarantine for this line. */
  pending: number;
};

/**
 * Inspection (spec 9.4).
 *
 * Each pending line gets two inputs that must add up to the quantity waiting, so
 * no unit can quietly vanish between the shelf and the bin. A mixed outcome splits
 * the line, and each half carries exactly one result.
 *
 * Both effects are stated before confirming because the stock movement is one-way.
 */
export function InspectDialog({
  orderId,
  storeName,
  lines,
  trigger,
}: {
  orderId: string;
  storeName: string;
  lines: PendingInspectionLine[];
  trigger: React.ReactNode;
}) {
  const router = useRouter();
  const [open, setOpen] = React.useState(false);
  const [pending, startTransition] = React.useTransition();
  const [values, setValues] = React.useState<Record<string, { restocked: string; damaged: string }>>({});
  const [note, setNote] = React.useState('');
  const [error, setError] = React.useState<string | null>(null);

  const openDialog = () => {
    const initial: Record<string, { restocked: string; damaged: string }> = {};
    for (const line of lines) initial[line.id] = { restocked: String(line.pending), damaged: '0' };
    setValues(initial);
    setNote('');
    setError(null);
    setOpen(true);
  };

  const parsed = lines.map((line) => {
    const entry = values[line.id] ?? { restocked: '0', damaged: '0' };
    return { line, restocked: Number(entry.restocked) || 0, damaged: Number(entry.damaged) || 0 };
  });
  const mismatch = parsed.filter((row) => row.restocked + row.damaged !== row.line.pending);
  const totalRestocked = parsed.reduce((total, row) => total + row.restocked, 0);
  const totalDamaged = parsed.reduce((total, row) => total + row.damaged, 0);
  const splits = parsed.filter((row) => row.restocked > 0 && row.damaged > 0);

  const setValue = (lineId: string, field: 'restocked' | 'damaged', value: string) => {
    setValues((current) => ({
      ...current,
      [lineId]: { ...(current[lineId] ?? { restocked: '0', damaged: '0' }), [field]: value },
    }));
  };

  /** Filling one input makes the other the remainder, which is what a clerk wants. */
  const autoFill = (lineId: string, pendingQuantity: number, field: 'restocked' | 'damaged') => {
    const entry = values[lineId] ?? { restocked: '0', damaged: '0' };
    const typed = Math.max(0, Math.min(pendingQuantity, Number(entry[field]) || 0));
    const other = field === 'restocked' ? 'damaged' : 'restocked';
    const next = { restocked: '0', damaged: '0' };
    next[field] = String(typed);
    next[other] = String(pendingQuantity - typed);
    setValues((current) => ({ ...current, [lineId]: next }));
  };

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    if (mismatch.length > 0) {
      return setError('Restocked and damaged must add up to the pending quantity on every line.');
    }
    if (totalRestocked + totalDamaged === 0) return setError('Enter how many units were restocked or damaged.');

    startTransition(async () => {
      // Each line closes on its own so a later failure never half-inspects the rest.
      for (const row of parsed) {
        if (row.restocked + row.damaged === 0) continue;
        const result = await inspectReturnLinesAction({
          orderId,
          orderLineId: row.line.id,
          restocked: row.restocked,
          damaged: row.damaged,
          note: note.trim() || null,
        });
        if (!result.ok) {
          toast.error(result.error);
          return;
        }
      }
      toast.success(`Inspected: ${totalRestocked} restocked, ${totalDamaged} damaged.`);
      setOpen(false);
      router.refresh();
    });
  };

  return (
    <>
      <span onClick={openDialog} className="contents">
        {trigger}
      </span>
      <Dialog open={open} onOpenChange={(next) => { if (!next) setOpen(false); }}>
        <DialogContent className="sm:max-w-2xl">
          <form onSubmit={submit}>
            <DialogHeader>
              <DialogTitle>Inspect returned goods</DialogTitle>
              <DialogDescription>
                Restocked units move to On-hand at {storeName} and become available. Damaged units move to Damaged stock and are not sellable. This cannot be undone.
              </DialogDescription>
            </DialogHeader>

            <div className="max-h-[55vh] space-y-2 overflow-y-auto py-4">
              {lines.length === 0 ? (
                <p className="rounded-md border p-3 text-center text-xs text-muted-foreground">Nothing is waiting for inspection.</p>
              ) : (
                lines.map((line) => {
                  const entry = values[line.id] ?? { restocked: '0', damaged: '0' };
                  const row = parsed.find((candidate) => candidate.line.id === line.id)!;
                  const bad = row.restocked + row.damaged !== line.pending;
                  return (
                    <div key={line.id} className={`rounded-md border p-2.5 ${bad ? 'border-destructive/50' : ''}`}>
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="min-w-0">
                          <p className="truncate text-sm font-medium">
                            {line.productTitle}
                            {line.variantLabel ? <span className="text-muted-foreground"> · {line.variantLabel}</span> : null}
                          </p>
                          <p className="text-[11px] text-muted-foreground">
                            <span className="font-mono">{line.sku}</span> · {line.pending} awaiting inspection
                          </p>
                        </div>
                        <div className="flex items-center gap-2">
                          <div className="space-y-1">
                            <Label htmlFor={`restocked-${line.id}`} className="text-[11px]">
                              Restocked
                            </Label>
                            <Input
                              id={`restocked-${line.id}`}
                              type="number"
                              min={0}
                              max={line.pending}
                              value={entry.restocked}
                              onChange={(event) => setValue(line.id, 'restocked', event.target.value)}
                              onBlur={() => autoFill(line.id, line.pending, 'restocked')}
                              className="w-20"
                            />
                          </div>
                          <div className="space-y-1">
                            <Label htmlFor={`damaged-${line.id}`} className="text-[11px]">
                              Damaged
                            </Label>
                            <Input
                              id={`damaged-${line.id}`}
                              type="number"
                              min={0}
                              max={line.pending}
                              value={entry.damaged}
                              onChange={(event) => setValue(line.id, 'damaged', event.target.value)}
                              onBlur={() => autoFill(line.id, line.pending, 'damaged')}
                              className="w-20"
                            />
                          </div>
                        </div>
                      </div>
                      {bad ? <p className="mt-1 text-[11px] text-destructive">Must add up to {line.pending}.</p> : null}
                    </div>
                  );
                })
              )}

              {splits.length > 0 ? (
                <p className="rounded-md border border-warning/40 bg-warning/10 p-2 text-[11px] text-warning-foreground dark:text-warning">
                  {splits.map((row) => `${row.line.productTitle}: ${row.restocked} restocked and ${row.damaged} damaged`).join(' · ')} — these
                  lines will be split so each part carries one outcome.
                </p>
              ) : null}

              <div className="space-y-1.5">
                <Label htmlFor="inspection-note">Note (optional)</Label>
                <Textarea id="inspection-note" value={note} onChange={(event) => setNote(event.target.value)} rows={2} maxLength={500} />
              </div>
              {error ? <p className="text-xs text-destructive">{error}</p> : null}
            </div>

            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setOpen(false)} disabled={pending}>
                Cancel
              </Button>
              <Button type="submit" loading={pending} disabled={lines.length === 0 || mismatch.length > 0}>
                <ClipboardCheck className="size-4" /> Confirm inspection
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
