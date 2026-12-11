'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { PackageCheck } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ResponsiveDialog } from '@/components/shared/responsive-dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { markReturnedAction } from '@/features/returns/actions';
import { toDateInputValue } from '@/lib/dates';
import { generateIdempotencyKey } from '@/lib/utils';

export type ExpectedReturn = {
  id: string;
  code: string;
  expected: number;
  received: number;
  restocked: number;
  damaged: number;
  outstanding: number;
  dispositionPending: number;
  actionQuantity: number;
  legacyDisposition: boolean;
  productTitle: string;
};

/** Receipt and stock disposition are recorded as one action; there is no inspection step. */
export function MarkReturnedDialog({
  defaultStoreId,
  stores,
  entries,
  trigger,
}: {
  defaultStoreId: string;
  stores: Array<{ id: string; name: string }>;
  entries: ExpectedReturn[];
  trigger: React.ReactNode;
}) {
  const router = useRouter();
  const [open, setOpen] = React.useState(false);
  const [pending, startTransition] = React.useTransition();
  const [selected, setSelected] = React.useState<Record<string, boolean>>({});
  const [quantities, setQuantities] = React.useState<Record<string, string>>({});
  const [dispositions, setDispositions] = React.useState<Record<string, 'RESTOCKED' | 'DAMAGED'>>({});
  const [storeId, setStoreId] = React.useState(defaultStoreId);
  const [receivedDate, setReceivedDate] = React.useState(toDateInputValue(new Date()));
  const [note, setNote] = React.useState('');
  const [idempotencyKey, setIdempotencyKey] = React.useState('');
  const formId = React.useId();

  const openDialog = () => {
    const initialSelected: Record<string, boolean> = {};
    const initialQuantities: Record<string, string> = {};
    const initialDispositions: Record<string, 'RESTOCKED' | 'DAMAGED'> = {};
    for (const entry of entries) {
      initialSelected[entry.id] = entry.actionQuantity > 0;
      initialQuantities[entry.id] = String(entry.actionQuantity);
      initialDispositions[entry.id] = 'RESTOCKED';
    }
    setSelected(initialSelected);
    setQuantities(initialQuantities);
    setDispositions(initialDispositions);
    setStoreId(defaultStoreId);
    setReceivedDate(toDateInputValue(new Date()));
    setNote('');
    setIdempotencyKey(generateIdempotencyKey());
    setOpen(true);
  };

  const eligible = entries.filter((entry) => entry.actionQuantity > 0);
  const chosen = eligible.filter((entry) => selected[entry.id]);
  const units = chosen.reduce((total, entry) => total + (Number(quantities[entry.id]) || 0), 0);
  const validQuantities = chosen.every((entry) => {
    const quantity = Number(quantities[entry.id]);
    return Number.isInteger(quantity) && quantity > 0 && quantity <= entry.actionQuantity;
  });

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    if (chosen.length === 0 || !validQuantities || !storeId) return;
    startTransition(async () => {
      const result = await markReturnedAction({
        storeId,
        receipts: chosen.map((entry) => ({
          returnEntryId: entry.id,
          quantity: Number(quantities[entry.id]),
          disposition: dispositions[entry.id] ?? 'RESTOCKED',
        })),
        receivedDate,
        note: note.trim() || null,
        idempotencyKey,
      });
      if (result.ok) {
        toast.success(`${result.data.units} unit(s) received and dispositioned at ${result.data.storeName}.`);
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
        title="Mark as Returned"
        description="Record the quantity physically received, even when only part of an expected return arrived, and choose its sellable or damaged stock disposition. Legacy receipts still awaiting disposition are also listed here."
        maxWidth="max-w-2xl"
        footer={
          <>
            <Button type="button" variant="outline" onClick={() => setOpen(false)} disabled={pending}>
              Cancel
            </Button>
            <Button form={formId} type="submit" loading={pending} disabled={chosen.length === 0 || !validQuantities || !storeId}>
              <PackageCheck className="size-4" /> {chosen.length > 0 && chosen.every((entry) => entry.legacyDisposition) ? 'Disposition' : 'Mark as Returned'} {units || ''} unit(s)
            </Button>
          </>
        }
      >
        <form id={formId} onSubmit={submit} className="space-y-3">
          {eligible.length === 0 ? (
            <p className="rounded-md border p-3 text-center text-xs text-muted-foreground">No expected return quantities remain outstanding.</p>
          ) : (
            <div className="space-y-2">
              {eligible.map((entry) => (
                <div key={entry.id} className="grid min-w-0 grid-cols-[2.75rem_minmax(0,1fr)_5.5rem] items-start gap-2 rounded-md border p-2 text-sm sm:grid-cols-[2.75rem_minmax(0,1fr)_5.5rem_8.5rem] md:grid-cols-[1rem_minmax(0,1fr)_5.5rem_8.5rem]">
                  <label className="flex size-11 shrink-0 cursor-pointer items-center justify-center md:mt-1 md:size-4">
                    <input
                      type="checkbox"
                      aria-label={`Receive ${entry.productTitle}`}
                      className="size-4 accent-primary"
                      checked={Boolean(selected[entry.id])}
                      onChange={(event) => setSelected((current) => ({ ...current, [entry.id]: event.target.checked }))}
                    />
                  </label>
                  <span className="min-w-0 break-words">
                    <span className="block font-medium">{entry.productTitle}</span>
                    <span className="block text-[11px] text-muted-foreground">
                      {entry.code} · expected {entry.expected}, received {entry.received}, outstanding {entry.outstanding}
                    </span>
                    {entry.legacyDisposition && entry.dispositionPending > 0 ? (
                      <span className="block text-[11px] text-warning-foreground dark:text-warning">{entry.dispositionPending} legacy received unit(s) still need disposition</span>
                    ) : null}
                    <span className="block text-[11px] text-muted-foreground">restocked {entry.restocked} · damaged {entry.damaged}</span>
                  </span>
                  <Input
                    aria-label={`${entry.legacyDisposition ? 'Quantity to disposition' : 'Received quantity'} of ${entry.productTitle}`}
                    type="number"
                    min={1}
                    max={entry.actionQuantity}
                    value={quantities[entry.id] ?? '0'}
                    onChange={(event) => setQuantities((current) => ({ ...current, [entry.id]: event.target.value }))}
                    disabled={!selected[entry.id]}
                    className="h-8"
                  />
                  <div className="col-span-3 w-full sm:col-span-1">
                    <Select
                      value={dispositions[entry.id] ?? 'RESTOCKED'}
                      onValueChange={(value) => setDispositions((current) => ({ ...current, [entry.id]: value as 'RESTOCKED' | 'DAMAGED' }))}
                      disabled={!selected[entry.id]}
                    >
                      <SelectTrigger className="h-8 w-full" aria-label={`Disposition for ${entry.productTitle}`}>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="RESTOCKED">Returned / restock</SelectItem>
                        <SelectItem value="DAMAGED">Damaged</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                </div>
              ))}
            </div>
          )}

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="return-receiving-store">Return store</Label>
              <Select value={storeId} onValueChange={setStoreId}>
                <SelectTrigger id="return-receiving-store" aria-label="Return store">
                  <SelectValue placeholder="Choose a store" />
                </SelectTrigger>
                <SelectContent>
                  {stores.map((store) => <SelectItem key={store.id} value={store.id}>{store.name}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="return-received-date">Received date</Label>
              <Input id="return-received-date" type="date" value={receivedDate} onChange={(event) => setReceivedDate(event.target.value)} />
            </div>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="return-receipt-note">Note (optional)</Label>
            <Textarea id="return-receipt-note" value={note} onChange={(event) => setNote(event.target.value)} rows={2} maxLength={500} placeholder="Short note about the receipt or disposition" />
          </div>
          <p className="rounded-md border border-info/30 bg-info/5 p-2.5 text-xs">
            {units} unit(s) will be recorded at {stores.find((store) => store.id === storeId)?.name ?? 'the selected store'}; restocked units return to sellable stock immediately and damaged units go to the damage bucket.
          </p>
        </form>
      </ResponsiveDialog>
    </>
  );
}
