'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { toast } from 'sonner';
import { ArrowLeftRight, Plus, Search, X } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { StatusBadge } from '@/components/shared/status-badge';
import { cancelExchangeAction, createExchangeOrderAction, linkExchangeAction } from '@/features/returns/actions';
import { searchStockItemsAction } from '@/features/catalogue/picker-actions';
import { formatMoney } from '@/lib/money';
import { formatDateTime } from '@/lib/dates';

type Line = { id: string; productTitle: string; variantLabel: string | null; sku: string; unitPrice: string; returnable: number };
type LinkRow = {
  id: string;
  quantity: number;
  status: string;
  originalLineId: string;
  goodsReceivedAt: string | null;
  exchangeOrder: { id: string; code: string; internalStatus: string; customerCollectable: string } | null;
};

type PickerItem = { id: string; sku: string; title: string; variantLabel: string | null; price: string; listPrice: string; available: number };

/**
 * Exchange flow for a delivered order.
 *
 *   1. Pick the delivered lines the customer is sending back (the link).
 *   2. Pick the replacement item and price for each link — that creates a normal
 *      order carrying the difference, so stock, statuses and settlement all work
 *      exactly as they do for any other order.
 */
export function ExchangePanel({
  orderId,
  orderCode,
  storeId,
  lines,
  links,
  canExchange,
}: {
  orderId: string;
  orderCode: string;
  storeId: string;
  lines: Line[];
  links: LinkRow[];
  canExchange: boolean;
}) {
  const router = useRouter();
  const [pending, startTransition] = React.useTransition();
  const [dialog, setDialog] = React.useState<'link' | 'replacement' | 'cancel' | null>(null);

  const [selected, setSelected] = React.useState<Record<string, number>>({});
  const [linkNote, setLinkNote] = React.useState('');

  const [target, setTarget] = React.useState<LinkRow | null>(null);
  const [query, setQuery] = React.useState('');
  const [results, setResults] = React.useState<PickerItem[]>([]);
  const [picked, setPicked] = React.useState<PickerItem | null>(null);
  const [quantity, setQuantity] = React.useState('1');
  const [unitPrice, setUnitPrice] = React.useState('');
  const [deliveryCharge, setDeliveryCharge] = React.useState('0.00');
  const [searching, setSearching] = React.useState(false);
  const [cancelReason, setCancelReason] = React.useState('');

  const selectedLines = Object.entries(selected)
    .filter(([, value]) => value > 0)
    .map(([orderLineId, value]) => ({ orderLineId, quantity: value }));

  const run = (task: () => Promise<void>) =>
    startTransition(async () => {
      await task();
      router.refresh();
    });

  const search = async () => {
    setSearching(true);
    const result = await searchStockItemsAction({ query, storeId });
    setSearching(false);
    if (result.ok) setResults(result.data);
    else toast.error(result.error);
  };

  const submitLink = (event: React.FormEvent) => {
    event.preventDefault();
    if (selectedLines.length === 0) return toast.error('Pick at least one item.');
    run(async () => {
      const result = await linkExchangeAction({ orderId, lines: selectedLines, note: linkNote });
      if (result.ok) {
        toast.success('Exchange started. Pick the replacement item next.');
        setDialog(null);
        setSelected({});
        setLinkNote('');
      } else {
        toast.error(result.error);
      }
    });
  };

  const openReplacement = (link: LinkRow) => {
    setTarget(link);
    setPicked(null);
    setResults([]);
    setQuery('');
    setQuantity(String(link.quantity));
    setUnitPrice('');
    setDeliveryCharge('0.00');
    setDialog('replacement');
  };

  const submitReplacement = (event: React.FormEvent) => {
    event.preventDefault();
    if (!target || !picked) return toast.error('Pick the replacement item.');
    run(async () => {
      const result = await createExchangeOrderAction({
        exchangeLinkId: target.id,
        stockItemId: picked.id,
        quantity: Number(quantity),
        unitPrice: unitPrice || picked.price,
        deliveryCharge,
        amountPaid: null,
      });
      if (result.ok) {
        toast.success(`Replacement order ${result.data.code} created — customer pays ${formatMoney(result.data.collectable)}.`);
        setDialog(null);
        setTarget(null);
      } else {
        toast.error(result.error);
      }
    });
  };

  const cancel = (event: React.FormEvent) => {
    event.preventDefault();
    if (!target) return;
    run(async () => {
      const result = await cancelExchangeAction({ exchangeLinkId: target.id, reason: cancelReason });
      if (result.ok) {
        toast.success('Exchange cancelled.');
        setDialog(null);
        setTarget(null);
        setCancelReason('');
      } else {
        toast.error(result.error);
      }
    });
  };

  const sourceUnitPrice = Number(lines.find((line) => line.id === target?.originalLineId)?.unitPrice ?? 0);
  const difference = picked ? (Number(unitPrice || picked.price) - sourceUnitPrice) * Number(quantity || 0) : 0;
  // The replacement order credits the original units, then adds delivery, so the
  // amount the customer pays is the difference plus the delivery charge.
  const payable = difference + Number(deliveryCharge || 0);

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="flex items-center gap-2 text-base">
          <ArrowLeftRight className="size-4" /> Exchanges
          {canExchange && lines.some((line) => line.returnable > 0) ? (
            <Button size="sm" className="ml-auto" onClick={() => setDialog('link')} disabled={pending}>
              <Plus className="size-3.5" /> Start exchange
            </Button>
          ) : null}
        </CardTitle>
        <CardDescription>
          An exchange sends the original item back and creates a new order for the replacement. The difference is collected through that order, so stock and settlement behave
          normally.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-2">
        {links.length === 0 ? (
          <p className="rounded-lg border bg-card p-4 text-center text-xs text-muted-foreground">No exchanges on this order.</p>
        ) : (
          links.map((link) => {
            const source = lines.find((line) => line.id === link.originalLineId);
            return (
              <div key={link.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md border bg-card px-3 py-2 text-xs">
                <div className="min-w-0">
                  <p className="flex flex-wrap items-center gap-1.5">
                    <Badge variant="outline">{humanize(link.status)}</Badge>
                    <span className="font-medium">{source?.productTitle ?? 'item'}</span>
                    <span className="text-muted-foreground">×{link.quantity}</span>
                    {link.exchangeOrder ? (
                      <Link href={`/orders/${link.exchangeOrder.id}`} className="font-mono underline underline-offset-2">
                        {link.exchangeOrder.code}
                      </Link>
                    ) : null}
                  </p>
                  <p className="text-muted-foreground">
                    {link.goodsReceivedAt ? `original goods received ${formatDateTime(link.goodsReceivedAt)}` : 'waiting for the replacement order'}
                    {link.exchangeOrder ? ` · customer pays ${formatMoney(link.exchangeOrder.customerCollectable)}` : ''}
                  </p>
                </div>
                <div className="flex gap-1.5">
                  {link.exchangeOrder ? (
                    <StatusBadge status={link.exchangeOrder.internalStatus} />
                  ) : link.status !== 'CANCELLED' ? (
                    <>
                      <Button size="sm" variant="outline" onClick={() => { setTarget(link); setCancelReason(''); setDialog('cancel'); }} disabled={pending}>
                        <X className="size-3.5" /> Cancel
                      </Button>
                      <Button size="sm" onClick={() => openReplacement(link)} disabled={pending}>
                        <Plus className="size-3.5" /> Pick replacement
                      </Button>
                    </>
                  ) : null}
                </div>
              </div>
            );
          })
        )}
      </CardContent>

      <Dialog open={dialog === 'link'} onOpenChange={(open) => { if (!open) setDialog(null); }}>
        <DialogContent className="sm:max-w-lg">
          <form onSubmit={submitLink}>
            <DialogHeader>
              <DialogTitle>Start an exchange for {orderCode}</DialogTitle>
              <DialogDescription>Choose what the customer is sending back. The replacement is picked on the next step.</DialogDescription>
            </DialogHeader>
            <div className="space-y-2 py-4">
              {lines.filter((line) => line.returnable > 0).map((line) => (
                <div key={line.id} className="flex items-center gap-2 rounded-md border p-2">
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm">{line.productTitle}</p>
                    <p className="text-[11px] text-muted-foreground">
                      <span className="font-mono">{line.sku}</span> · {formatMoney(line.unitPrice)} · up to {line.returnable}
                    </p>
                  </div>
                  <Input
                    aria-label={`Exchange quantity of ${line.productTitle}`}
                    type="number"
                    min={0}
                    max={line.returnable}
                    value={selected[line.id] ?? 0}
                    onChange={(event) => {
                      const next = Math.max(0, Math.min(line.returnable, Number(event.target.value) || 0));
                      setSelected((current) => ({ ...current, [line.id]: next }));
                    }}
                    className="w-20"
                  />
                </div>
              ))}
              <div className="space-y-1.5">
                <Label htmlFor="exchange-note">Note (optional)</Label>
                <Input id="exchange-note" value={linkNote} onChange={(event) => setLinkNote(event.target.value)} maxLength={500} />
              </div>
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setDialog(null)} disabled={pending}>
                Cancel
              </Button>
              <Button type="submit" loading={pending} disabled={selectedLines.length === 0}>
                Start exchange
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={dialog === 'replacement'} onOpenChange={(open) => { if (!open) setDialog(null); }}>
        <DialogContent className="sm:max-w-lg">
          <form onSubmit={submitReplacement}>
            <DialogHeader>
              <DialogTitle>Replacement item</DialogTitle>
              <DialogDescription>This creates a new order for the replacement and links it to {orderCode}.</DialogDescription>
            </DialogHeader>
            <div className="space-y-3 py-4">
              <div className="space-y-1.5">
                <Label>Find the replacement</Label>
                <div className="flex gap-2">
                  <Input
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') {
                        event.preventDefault();
                        void search();
                      }
                    }}
                    placeholder="SKU or product name"
                  />
                  <Button type="button" variant="outline" onClick={search} loading={searching}>
                    <Search className="size-4" />
                  </Button>
                </div>
                {results.length > 0 ? (
                  <div className="max-h-40 space-y-1 overflow-y-auto rounded-md border p-1">
                    {results.map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => {
                          setPicked(item);
                          setUnitPrice(item.price);
                          setResults([]);
                        }}
                        className="flex w-full items-center justify-between gap-2 rounded px-2 py-1.5 text-left text-xs hover:bg-muted"
                      >
                        <span className="min-w-0">
                          <span className="block truncate font-medium">{item.title}</span>
                          <span className="text-muted-foreground">
                            <span className="font-mono">{item.sku}</span> · {item.available} available
                          </span>
                        </span>
                        <span className="tabular-nums">{formatMoney(item.price)}</span>
                      </button>
                    ))}
                  </div>
                ) : null}
                {picked ? (
                  <p className="rounded-md border bg-muted/30 px-2 py-1.5 text-xs">
                    Selected: <span className="font-medium">{picked.title}</span> <span className="font-mono">{picked.sku}</span>
                  </p>
                ) : null}
              </div>
              <div className="grid gap-3 sm:grid-cols-3">
                <div className="space-y-1.5">
                  <Label htmlFor="exchange-qty">Quantity</Label>
                  <Input id="exchange-qty" type="number" min={1} max={target?.quantity ?? 1} value={quantity} onChange={(event) => setQuantity(event.target.value)} />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="exchange-price">Unit price</Label>
                  <Input id="exchange-price" value={unitPrice} onChange={(event) => setUnitPrice(event.target.value)} inputMode="decimal" />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="exchange-delivery">Delivery charge</Label>
                  <Input id="exchange-delivery" value={deliveryCharge} onChange={(event) => setDeliveryCharge(event.target.value)} inputMode="decimal" />
                </div>
              </div>
              {picked ? (
                <div className="space-y-1 rounded-md border bg-muted/20 px-2.5 py-2 text-xs">
                  <p className="flex justify-between text-muted-foreground">
                    <span>Replacement value</span>
                    <span className="tabular-nums">{formatMoney((Number(unitPrice || picked.price) * Number(quantity || 0)).toFixed(2))}</span>
                  </p>
                  <p className="flex justify-between text-muted-foreground">
                    <span>Credit for the returned item</span>
                    <span className="tabular-nums">−{formatMoney((sourceUnitPrice * Number(quantity || 0)).toFixed(2))}</span>
                  </p>
                  <p className="flex justify-between text-muted-foreground">
                    <span>Delivery charge</span>
                    <span className="tabular-nums">{formatMoney(Number(deliveryCharge || 0).toFixed(2))}</span>
                  </p>
                  <p className="flex justify-between border-t pt-1 font-medium text-foreground">
                    <span>Customer pays on the new order</span>
                    <span className="tabular-nums">{formatMoney(payable.toFixed(2))}</span>
                  </p>
                  {difference < 0 ? (
                    <p className="text-warning-foreground dark:text-warning">
                      The replacement is cheaper by {formatMoney(Math.abs(difference).toFixed(2))}. Record that as a refund first — an exchange cannot return money.
                    </p>
                  ) : null}
                </div>
              ) : null}
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setDialog(null)} disabled={pending}>
                Cancel
              </Button>
              <Button type="submit" loading={pending} disabled={!picked || difference < 0 || payable < 0}>
                Create replacement order
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={dialog === 'cancel'} onOpenChange={(open) => { if (!open) setDialog(null); }}>
        <DialogContent className="sm:max-w-md">
          <form onSubmit={cancel}>
            <DialogHeader>
              <DialogTitle>Cancel this exchange?</DialogTitle>
              <DialogDescription>The units become returnable again on the original order.</DialogDescription>
            </DialogHeader>
            <div className="space-y-1.5 py-4">
              <Label htmlFor="exchange-cancel-reason">Reason</Label>
              <Input id="exchange-cancel-reason" value={cancelReason} onChange={(event) => setCancelReason(event.target.value)} maxLength={500} required />
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setDialog(null)} disabled={pending}>
                Keep exchange
              </Button>
              <Button type="submit" variant="destructive" loading={pending} disabled={cancelReason.trim().length < 5}>
                Cancel exchange
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </Card>
  );
}

const humanize = (value: string) =>
  value
    .replaceAll('_', ' ')
    .toLowerCase()
    .replace(/^./, (character) => character.toUpperCase());
