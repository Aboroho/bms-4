'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { PackageCheck } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ResponsiveDialog } from '@/components/shared/responsive-dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { markReturnedAction } from '@/features/returns/actions';
import { toDateInputValue } from '@/lib/dates';

/**
 * Mark Returned (spec 9.3 / BP-56).
 *
 * The goods are physically back. They go into Pending Inspection at the order's
 * store — no location is chosen, because there is only one sensible place for a
 * parcel that just arrived — and a Return Receipt movement is recorded.
 */
export function MarkReturnedDialog({
  storeName,
  entries,
  trigger,
}: {
  storeName: string;
  /** Return references still in transit, with the units each carries. */
  entries: Array<{ id: string; code: string; quantity: number; productTitle: string }>;
  trigger: React.ReactNode;
}) {
  const router = useRouter();
  const [open, setOpen] = React.useState(false);
  const [pending, startTransition] = React.useTransition();
  const [selected, setSelected] = React.useState<Record<string, boolean>>({});
  const [receivedDate, setReceivedDate] = React.useState(toDateInputValue(new Date()));
  const formId = React.useId();

  const openDialog = () => {
    const initial: Record<string, boolean> = {};
    for (const entry of entries) initial[entry.id] = true;
    setSelected(initial);
    setReceivedDate(toDateInputValue(new Date()));
    setOpen(true);
  };

  const chosen = entries.filter((entry) => selected[entry.id]);
  const units = chosen.reduce((total, entry) => total + entry.quantity, 0);

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    if (chosen.length === 0) return toast.error('Pick at least one return to receive.');
    startTransition(async () => {
      const result = await markReturnedAction({ returnEntryIds: chosen.map((entry) => entry.id), receivedDate });
      if (result.ok) {
        toast.success(`${result.data.units} unit(s) received into Pending Inspection at ${result.data.storeName}.`);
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
      <ResponsiveDialog
        open={open}
        onOpenChange={setOpen}
        title="Mark returned"
        description="The parcel is physically back from the courier or the customer."
        footer={
          <>
            <Button type="button" variant="outline" onClick={() => setOpen(false)} disabled={pending}>
              Cancel
            </Button>
            <Button form={formId} type="submit" loading={pending} disabled={units === 0}>
              <PackageCheck className="size-4" /> Mark returned
            </Button>
          </>
        }
      >
        <form id={formId} onSubmit={submit} className="space-y-3">
          {entries.length === 0 ? (
            <p className="rounded-md border p-3 text-center text-xs text-muted-foreground">Nothing is on its way back.</p>
          ) : (
            <div className="space-y-1.5">
              {entries.map((entry) => (
                <label key={entry.id} className="flex min-w-0 items-start gap-2 rounded-md border p-2 text-sm">
                  <input
                    type="checkbox"
                    className="mt-0.5 size-4 shrink-0 accent-primary"
                    checked={Boolean(selected[entry.id])}
                    onChange={(event) => setSelected((current) => ({ ...current, [entry.id]: event.target.checked }))}
                  />
                  <span className="min-w-0 flex-1 break-words">{entry.productTitle}</span>
                  <span className="max-w-[35%] shrink-0 break-all font-mono text-[11px] text-muted-foreground">{entry.code}</span>
                  <span className="shrink-0 tabular-nums">×{entry.quantity}</span>
                </label>
              ))}
            </div>
          )}

          <div className="space-y-1.5">
            <Label htmlFor="received-date">Received date</Label>
            <Input id="received-date" type="date" value={receivedDate} onChange={(event) => setReceivedDate(event.target.value)} />
          </div>

          <p className="rounded-md border border-warning/40 bg-warning/10 p-2.5 text-xs">
            {units} unit{units === 1 ? '' : 's'} will be added to Pending Inspection at {storeName}. They are not available for sale until inspected.
          </p>
        </form>
      </ResponsiveDialog>
    </>
  );
}
