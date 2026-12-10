'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { ArrowLeftRight, PackageCheck } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { linkExchangeAction, receiveExchangeGoodsAction } from '@/features/returns/actions';
import { toDateInputValue } from '@/lib/dates';

export type ExchangeEligibleLine = {
  id: string;
  productTitle: string;
  variantLabel: string | null;
  sku: string;
  /** Delivered units that are not already in Exchange Processing or Exchanged. */
  eligible: number;
};

/**
 * Select the original items for an exchange (spec 10.1).
 *
 * Only Delivered units that are not already committed to an exchange can be
 * picked. A partial selection splits the line so the committed quantity gets its
 * own record and the rest stays Delivered.
 *
 * Next hands over to the normal order form; the server re-checks eligibility when
 * that order is created, so two clerks cannot exchange the same unit.
 */
export function SelectExchangeDialog({
  orderId,
  orderCode,
  lines,
  trigger,
}: {
  orderId: string;
  orderCode: string;
  lines: ExchangeEligibleLine[];
  trigger: React.ReactNode;
}) {
  const router = useRouter();
  const eligible = lines.filter((line) => line.eligible > 0);
  const [open, setOpen] = React.useState(false);
  const [pending, startTransition] = React.useTransition();
  const [checked, setChecked] = React.useState<Record<string, boolean>>({});
  const [quantities, setQuantities] = React.useState<Record<string, number>>({});

  const openDialog = () => {
    const initialChecked: Record<string, boolean> = {};
    const initialQuantities: Record<string, number> = {};
    for (const line of eligible) {
      initialChecked[line.id] = false;
      initialQuantities[line.id] = 1;
    }
    setChecked(initialChecked);
    setQuantities(initialQuantities);
    setOpen(true);
  };

  const selected = eligible.filter((line) => checked[line.id] && (quantities[line.id] ?? 0) > 0);
  const units = selected.reduce((total, line) => total + (quantities[line.id] ?? 0), 0);

  const next = (event: React.FormEvent) => {
    event.preventDefault();
    if (selected.length === 0) return toast.error('Pick at least one item to exchange.');
    startTransition(async () => {
      const result = await linkExchangeAction({
        orderId,
        lines: selected.map((line) => ({ orderLineId: line.id, quantity: Math.min(quantities[line.id] ?? 1, line.eligible) })),
        note: null,
      });
      if (!result.ok) {
        toast.error(result.error);
        return;
      }
      setOpen(false);
      // The normal create form opens prefilled for this exchange (10.2).
      router.push(`/orders/new?exchange=${orderId}&links=${result.data.linkIds.join(',')}`);
    });
  };

  return (
    <>
      <span onClick={openDialog} className="contents">
        {trigger}
      </span>
      <Dialog open={open} onOpenChange={(nextOpen) => { if (!nextOpen) setOpen(false); }}>
        {/* @mobile-ok short dialog: a handful of controls, readable at phone width */}
        <DialogContent className="sm:max-w-xl">
          <form onSubmit={next}>
            <DialogHeader>
              <DialogTitle>Exchange items from {orderCode}</DialogTitle>
              <DialogDescription>
                Choose what the customer is sending back. Only delivered units that are not already being exchanged can be picked.
              </DialogDescription>
            </DialogHeader>

            <div className="max-h-[55vh] space-y-1.5 overflow-y-auto py-4">
              {eligible.length === 0 ? (
                <p className="rounded-md border p-3 text-center text-xs text-muted-foreground">No delivered line still has units eligible for exchange.</p>
              ) : (
                eligible.map((line) => {
                  const quantity = quantities[line.id] ?? 1;
                  return (
                    <div key={line.id} className="rounded-md border p-2">
                      <div className="flex items-center gap-2">
                        <input
                          type="checkbox"
                          aria-label={`Exchange ${line.productTitle}`}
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
                            <span className="font-mono">{line.sku}</span> · {line.eligible} still eligible
                          </p>
                        </div>
                        <Input
                          aria-label={`Exchange quantity of ${line.productTitle}`}
                          type="number"
                          min={0}
                          max={line.eligible}
                          value={quantity}
                          onChange={(event) =>
                            setQuantities((current) => ({
                              ...current,
                              [line.id]: Math.max(0, Math.min(line.eligible, Number(event.target.value) || 0)),
                            }))
                          }
                          className="w-20"
                        />
                      </div>
                    </div>
                  );
                })
              )}
              <p className="text-[11px] text-muted-foreground">{units} unit(s) selected. The new order is created on the next screen.</p>
            </div>

            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setOpen(false)} disabled={pending}>
                Cancel
              </Button>
              <Button type="submit" loading={pending} disabled={units === 0}>
                <ArrowLeftRight className="size-4" /> Next
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}

/**
 * Receive Exchanged Goods (spec 10.3 / BP-61).
 *
 * The original item came back. Units go into Pending Inspection at the original
 * order's store and are inspected like any return. Not receiving them never blocks
 * the exchange from completing — the warning just stays visible.
 */
export function ReceiveExchangeGoodsDialog({
  links,
  storeName,
  trigger,
}: {
  links: Array<{ id: string; quantity: number; productTitle: string; sku: string; received: boolean }>;
  storeName: string;
  trigger: React.ReactNode;
}) {
  const router = useRouter();
  const [open, setOpen] = React.useState(false);
  const [pending, startTransition] = React.useTransition();
  const [selected, setSelected] = React.useState<Record<string, boolean>>({});
  const [receivedDate, setReceivedDate] = React.useState(toDateInputValue(new Date()));
  const openLinks = links.filter((link) => !link.received);

  const openDialog = () => {
    const initial: Record<string, boolean> = {};
    for (const link of openLinks) initial[link.id] = true;
    setSelected(initial);
    setReceivedDate(toDateInputValue(new Date()));
    setOpen(true);
  };

  const chosen = openLinks.filter((link) => selected[link.id]);
  const units = chosen.reduce((total, link) => total + link.quantity, 0);

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    if (chosen.length === 0) return toast.error('Pick at least one item.');
    startTransition(async () => {
      const result = await receiveExchangeGoodsAction({ linkIds: chosen.map((link) => link.id), quantity: null, receivedDate });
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
      <Dialog open={open} onOpenChange={(nextOpen) => { if (!nextOpen) setOpen(false); }}>
        {/* @mobile-ok short dialog: a handful of controls, readable at phone width */}
        <DialogContent className="sm:max-w-lg">
          <form onSubmit={submit}>
            <DialogHeader>
              <DialogTitle>Receive exchanged goods</DialogTitle>
              <DialogDescription>The customer sent the original item back for this exchange.</DialogDescription>
            </DialogHeader>

            <div className="space-y-3 py-4">
              {openLinks.length === 0 ? (
                <p className="rounded-md border p-3 text-center text-xs text-muted-foreground">Every exchanged item has already been received.</p>
              ) : (
                <div className="space-y-1.5">
                  {openLinks.map((link) => (
                    <label key={link.id} className="flex items-center gap-2 rounded-md border p-2 text-sm">
                      <input
                        type="checkbox"
                        className="size-4 accent-primary"
                        checked={Boolean(selected[link.id])}
                        onChange={(event) => setSelected((current) => ({ ...current, [link.id]: event.target.checked }))}
                      />
                      <span className="min-w-0 flex-1 truncate">{link.productTitle}</span>
                      <span className="font-mono text-[11px] text-muted-foreground">{link.sku}</span>
                      <span className="tabular-nums">×{link.quantity}</span>
                    </label>
                  ))}
                </div>
              )}

              <div className="space-y-1.5">
                <Label htmlFor="exchange-received-date">Received date</Label>
                <Input id="exchange-received-date" type="date" value={receivedDate} onChange={(event) => setReceivedDate(event.target.value)} />
              </div>

              <p className="rounded-md border border-warning/40 bg-warning/10 p-2.5 text-xs">
                {units} unit{units === 1 ? '' : 's'} will be added to Pending Inspection at {storeName}. They are not available for sale until
                inspected.
              </p>
            </div>

            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setOpen(false)} disabled={pending}>
                Cancel
              </Button>
              <Button type="submit" loading={pending} disabled={units === 0}>
                <PackageCheck className="size-4" /> Receive goods
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
