'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { ClipboardCheck } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ResponsiveDialog } from '@/components/shared/responsive-dialog';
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
    return {
      line,
      restocked: Number(entry.restocked) || 0,
      damaged: Number(entry.damaged) || 0,
    };
  });
  const mismatch = parsed.filter((row) => row.restocked + row.damaged !== row.line.pending);
  const totalRestocked = parsed.reduce((total, row) => total + row.restocked, 0);
  const totalDamaged = parsed.reduce((total, row) => total + row.damaged, 0);
  const splits = parsed.filter((row) => row.restocked > 0 && row.damaged > 0);

  const setValue = (lineId: string, field: 'restocked' | 'damaged', value: string) => {
    setValues((current) => ({
      ...current,
      [lineId]: {
        ...(current[lineId] ?? { restocked: '0', damaged: '0' }),
        [field]: value,
      },
    }));
  };

  /** Filling one input makes the other the remainder, which is what a clerk wants. */
  /** Set both boxes at once — the "all sellable" / "all damaged" shortcuts. */
  const setPair = (lineId: string, restocked: string, damaged: string) => {
    setValues((current) => ({ ...current, [lineId]: { restocked, damaged } }));
  };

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
      <ResponsiveDialog
        open={open}
        onOpenChange={(next) => {
          if (!next) setOpen(false);
        }}
        title="Inspect returned goods"
        description={`You are deciding what happens to each returned unit at ${storeName}.`}
        maxWidth="max-w-2xl"
        footer={
          <>
            <Button type="button" variant="outline" onClick={() => setOpen(false)} disabled={pending}>
              Cancel
            </Button>
            <Button
              type="button"
              onClick={(event) => void submit(event)}
              loading={pending}
              disabled={lines.length === 0 || mismatch.length > 0}
            >
              <ClipboardCheck className="size-4" /> Confirm inspection
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          {/*
            Plain-language key, once, rather than repeating the full explanation on
            every row. Staff inspect dozens of returns; the meaning has to be
            obvious at a glance, not re-read each time.
          */}
          <div className="grid gap-2 rounded-lg border bg-muted/30 p-2.5 text-xs sm:grid-cols-2">
            <p className="flex items-start gap-1.5">
              <span className="mt-1 size-2 shrink-0 rounded-full bg-success" aria-hidden />
              <span>
                <span className="font-medium">Back on the shelf</span> — sellable again at {storeName}, added to on-hand stock.
              </span>
            </p>
            <p className="flex items-start gap-1.5">
              <span className="mt-1 size-2 shrink-0 rounded-full bg-destructive" aria-hidden />
              <span>
                <span className="font-medium">Damaged</span> — moved to damaged stock and never sold.
              </span>
            </p>
          </div>

          <div className="space-y-2">
            {lines.length === 0 ? (
              <p className="rounded-md border p-3 text-center text-xs text-muted-foreground">Nothing is waiting for inspection.</p>
            ) : (
              lines.map((line) => {
                const entry = values[line.id] ?? {
                  restocked: '0',
                  damaged: '0',
                };
                const row = parsed.find((candidate) => candidate.line.id === line.id)!;
                const bad = row.restocked + row.damaged !== line.pending;
                return (
                  <div key={line.id} className={`rounded-md border p-2.5 ${bad ? 'border-destructive/50' : ''}`}>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="min-w-0">
                        <p className="break-words text-sm font-medium">
                          {line.productTitle}
                          {line.variantLabel ? <span className="text-muted-foreground"> · {line.variantLabel}</span> : null}
                        </p>
                        <p className="text-[11px] text-muted-foreground">
                          <span className="break-all font-mono">{line.sku}</span> · {line.pending} {line.pending === 1 ? 'unit' : 'units'} to check
                        </p>
                        <div className="mt-1 flex flex-wrap gap-1">
                          {/* The two answers that cover most returns, one tap each. */}
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            className="h-6 px-2 text-[11px]"
                            onClick={() => setPair(line.id, String(line.pending), '0')}
                          >
                            All sellable
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            className="h-6 px-2 text-[11px]"
                            onClick={() => setPair(line.id, '0', String(line.pending))}
                          >
                            All damaged
                          </Button>
                        </div>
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
                    <p className={`mt-1.5 text-[11px] ${bad ? 'text-destructive' : 'text-muted-foreground'}`}>
                      {bad
                        ? `${row.restocked + row.damaged} of ${line.pending} counted — the two boxes have to add up to ${line.pending}.`
                        : row.restocked > 0 && row.damaged > 0
                          ? `${row.restocked} back on the shelf, ${row.damaged} to damaged stock.`
                          : row.restocked > 0
                            ? `All ${row.restocked} back on the shelf.`
                            : row.damaged > 0
                              ? `All ${row.damaged} to damaged stock.`
                              : `Nothing selected yet for ${line.pending} ${line.pending === 1 ? 'unit' : 'units'}.`}
                    </p>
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
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="inspection-note">Note (optional)</Label>
            <Textarea
              id="inspection-note"
              value={note}
              onChange={(event) => setNote(event.target.value)}
              rows={2}
              maxLength={500}
              placeholder="Anything the next person should know, e.g. missing laces, scuffed sole."
            />
          </div>
          {error ? <p className="text-xs text-destructive">{error}</p> : null}
          <p className="text-[11px] text-muted-foreground">Stock moves as soon as you confirm and cannot be undone.</p>
        </div>
      </ResponsiveDialog>
    </>
  );
}
