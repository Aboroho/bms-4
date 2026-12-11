'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { ArrowLeftRight, PackageCheck } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ResponsiveDialog } from '@/components/shared/responsive-dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { receiveExchangeGoodsAction } from '@/features/returns/actions';
import { toDateInputValue } from '@/lib/dates';
import { generateIdempotencyKey } from '@/lib/utils';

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
 * picked. The selection remains temporary while staff choose replacement items.
 *
 * The normal order form receives the selection in its URL state; the server
 * re-checks eligibility and creates the relationship only in the replacement
 * order's transaction, so a failed save leaves the original unchanged.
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
  const [checked, setChecked] = React.useState<Record<string, boolean>>({});
  const [quantities, setQuantities] = React.useState<Record<string, number>>({});
  const formId = React.useId();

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
    const selections = selected.map((line) => ({
      orderLineId: line.id,
      quantity: Math.min(quantities[line.id] ?? 1, line.eligible),
    }));
    const query = new URLSearchParams({
      exchange: orderId,
      selections: selections.map((selection) => `${selection.orderLineId}:${selection.quantity}`).join(','),
    });
    setOpen(false);
    // The pick stays in the URL/form state only. ExchangeLink rows and original
    // line changes are written together only if the replacement order saves.
    router.push(`/orders/new?${query.toString()}`);
  };

  return (
    <>
      <span onClick={openDialog} className="contents">
        {trigger}
      </span>
      <ResponsiveDialog
        open={open}
        onOpenChange={setOpen}
        title={`Exchange items from ${orderCode}`}
        description="Choose the original units. This selection is temporary and does not change the order until the replacement order saves successfully."
        maxWidth="max-w-xl"
        footer={
          <>
            <Button type="button" variant="outline" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button form={formId} type="submit" disabled={units === 0}>
              <ArrowLeftRight className="size-4" /> Next
            </Button>
          </>
        }
      >
        <form id={formId} onSubmit={next} className="space-y-1.5">
          {eligible.length === 0 ? (
            <p className="rounded-md border p-3 text-center text-xs text-muted-foreground">No delivered line still has units eligible for exchange.</p>
          ) : (
            eligible.map((line) => {
              const quantity = quantities[line.id] ?? 1;
              return (
                <div key={line.id} className="rounded-md border p-2">
                  <div className="grid min-w-0 grid-cols-[2.75rem_minmax(0,1fr)_5rem] items-start gap-2 md:grid-cols-[1rem_minmax(0,1fr)_5rem]">
                    <label className="flex size-11 shrink-0 cursor-pointer items-center justify-center md:mt-1 md:size-4">
                      <input
                        type="checkbox"
                        aria-label={`Exchange ${line.productTitle}`}
                        className="size-4 accent-primary"
                        checked={Boolean(checked[line.id])}
                        onChange={(event) => setChecked((current) => ({ ...current, [line.id]: event.target.checked }))}
                      />
                    </label>
                    <div className="min-w-0">
                      <p className="break-words text-sm font-medium">
                        {line.productTitle}
                        {line.variantLabel ? <span className="text-muted-foreground"> · {line.variantLabel}</span> : null}
                      </p>
                      <p className="text-[11px] text-muted-foreground">
                        <span className="break-all font-mono">{line.sku}</span> · {line.eligible} still eligible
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
                      className="w-full"
                    />
                  </div>
                </div>
              );
            })
          )}
          <p className="text-[11px] text-muted-foreground">{units} unit(s) selected. The new order is created on the next screen.</p>
        </form>
      </ResponsiveDialog>
    </>
  );
}

/** Receive original exchange goods and disposition each received quantity in one action. */
export function ReceiveExchangeGoodsDialog({
  links,
  defaultStoreId,
  stores,
  trigger,
}: {
  links: Array<{
    id: string;
    quantity: number;
    received: number;
    restocked: number;
    damaged: number;
    outstanding: number;
    productTitle: string;
    sku: string;
  }>;
  defaultStoreId: string;
  stores: Array<{ id: string; name: string }>;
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
  const openLinks = links.filter((link) => link.outstanding > 0);

  const openDialog = () => {
    const initialSelected: Record<string, boolean> = {};
    const initialQuantities: Record<string, string> = {};
    const initialDispositions: Record<string, 'RESTOCKED' | 'DAMAGED'> = {};
    for (const link of openLinks) {
      initialSelected[link.id] = true;
      initialQuantities[link.id] = String(link.outstanding);
      initialDispositions[link.id] = 'RESTOCKED';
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

  const chosen = openLinks.filter((link) => selected[link.id]);
  const units = chosen.reduce((total, link) => total + (Number(quantities[link.id]) || 0), 0);
  const validQuantities = chosen.every((link) => {
    const quantity = Number(quantities[link.id]);
    return Number.isInteger(quantity) && quantity > 0 && quantity <= link.outstanding;
  });

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    if (chosen.length === 0 || !validQuantities || !storeId) return;
    startTransition(async () => {
      const result = await receiveExchangeGoodsAction({
        storeId,
        receipts: chosen.map((link) => ({
          exchangeLinkId: link.id,
          quantity: Number(quantities[link.id]),
          disposition: dispositions[link.id] ?? 'RESTOCKED',
        })),
        receivedDate,
        note: note.trim() || null,
        idempotencyKey,
      });
      if (result.ok) {
        toast.success(`${result.data.units} original unit(s) received and dispositioned at ${result.data.storeName}.`);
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
        title="Receive original exchange goods"
        description="Replacement delivery is tracked separately. Select only the original units physically received and choose their disposition now."
        maxWidth="max-w-2xl"
        footer={
          <>
            <Button type="button" variant="outline" onClick={() => setOpen(false)} disabled={pending}>
              Cancel
            </Button>
            <Button form={formId} type="submit" loading={pending} disabled={chosen.length === 0 || !validQuantities || !storeId}>
              <PackageCheck className="size-4" /> Receive {units || ''} unit(s)
            </Button>
          </>
        }
      >
        <form id={formId} onSubmit={submit} className="space-y-3">
          {openLinks.length === 0 ? (
            <p className="rounded-md border p-3 text-center text-xs text-muted-foreground">All expected original goods have been accounted for.</p>
          ) : (
            <div className="space-y-2">
              {openLinks.map((link) => (
                <div key={link.id} className="grid min-w-0 grid-cols-[2.75rem_minmax(0,1fr)_5.5rem] items-start gap-2 rounded-md border p-2 text-sm sm:grid-cols-[2.75rem_minmax(0,1fr)_5.5rem_8.5rem] md:grid-cols-[1rem_minmax(0,1fr)_5.5rem_8.5rem]">
                  <label className="flex size-11 shrink-0 cursor-pointer items-center justify-center md:mt-1 md:size-4">
                    <input
                      type="checkbox"
                      aria-label={`Receive original ${link.productTitle}`}
                      className="size-4 accent-primary"
                      checked={Boolean(selected[link.id])}
                      onChange={(event) => setSelected((current) => ({ ...current, [link.id]: event.target.checked }))}
                    />
                  </label>
                  <span className="min-w-0 break-words">
                    <span className="block font-medium">{link.productTitle}</span>
                    <span className="block break-all font-mono text-[11px] text-muted-foreground">{link.sku}</span>
                    <span className="block text-[11px] text-muted-foreground">expected {link.quantity} · received {link.received} · restocked {link.restocked} · damaged {link.damaged} · outstanding {link.outstanding}</span>
                  </span>
                  <Input
                    aria-label={`Received original quantity of ${link.productTitle}`}
                    type="number"
                    min={1}
                    max={link.outstanding}
                    value={quantities[link.id] ?? '0'}
                    onChange={(event) => setQuantities((current) => ({ ...current, [link.id]: event.target.value }))}
                    disabled={!selected[link.id]}
                    className="h-8"
                  />
                  <div className="col-span-3 w-full sm:col-span-1">
                    <Select
                      value={dispositions[link.id] ?? 'RESTOCKED'}
                      onValueChange={(value) => setDispositions((current) => ({ ...current, [link.id]: value as 'RESTOCKED' | 'DAMAGED' }))}
                      disabled={!selected[link.id]}
                    >
                      <SelectTrigger className="h-8 w-full" aria-label={`Disposition for original ${link.productTitle}`}>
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
              <Label htmlFor="exchange-receiving-store">Return store</Label>
              <Select value={storeId} onValueChange={setStoreId}>
                <SelectTrigger id="exchange-receiving-store" aria-label="Return store">
                  <SelectValue placeholder="Choose a store" />
                </SelectTrigger>
                <SelectContent>
                  {stores.map((store) => <SelectItem key={store.id} value={store.id}>{store.name}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="exchange-received-date">Received date</Label>
              <Input id="exchange-received-date" type="date" value={receivedDate} onChange={(event) => setReceivedDate(event.target.value)} />
            </div>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="exchange-receipt-note">Note (optional)</Label>
            <Textarea id="exchange-receipt-note" value={note} onChange={(event) => setNote(event.target.value)} rows={2} maxLength={500} placeholder="Short note about condition or receipt" />
          </div>
          <p className="rounded-md border border-info/30 bg-info/5 p-2.5 text-xs">
            {units} original unit(s) will be received at {stores.find((store) => store.id === storeId)?.name ?? 'the selected store'}; restocked items return to sellable stock immediately and damaged items go to the damage bucket.
          </p>
        </form>
      </ResponsiveDialog>
    </>
  );
}
