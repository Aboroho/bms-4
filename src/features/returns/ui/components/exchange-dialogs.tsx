'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { ArrowLeftRight } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ResponsiveDialog } from '@/components/shared/responsive-dialog';
import { Input } from '@/components/ui/input';
import { can } from '@/lib/auth/authorize';

export type ExchangeEligibleLine = {
  id: string;
  productTitle: string;
  variantLabel: string | null;
  sku: string;
  /** Snapshot image for the selector row; nullable for historical lines. */
  imageUrl?: string | null;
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
      <ResponsiveDialog mobileDefaultHeight={0.70}
        open={open}
        onOpenChange={setOpen}
        title={`Exchange items from ${orderCode}`}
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
                /*
                 * Each item: top row is the checkbox, the product image and the
                 * SKU — no product title or variant description. Bottom row is
                 * the quantity input beside the remaining eligible quantity.
                 */
                <div key={line.id} className="space-y-2 rounded-md border p-2">
                  <div className="flex min-w-0 items-center gap-2.5">
                    <label className="flex size-11 shrink-0 cursor-pointer items-center justify-center md:size-9">
                      <input
                        type="checkbox"
                        aria-label={`Exchange ${line.sku}`}
                        className="size-4 accent-primary"
                        checked={Boolean(checked[line.id])}
                        onChange={(event) => setChecked((current) => ({ ...current, [line.id]: event.target.checked }))}
                      />
                    </label>
                    {line.imageUrl ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={line.imageUrl} alt="" className="size-10 shrink-0 rounded-md border object-cover" />
                    ) : (
                      <span className="flex size-10 shrink-0 items-center justify-center rounded-md border bg-muted text-muted-foreground">
                        <ArrowLeftRight className="size-4" aria-hidden />
                      </span>
                    )}
                    <p className="min-w-0 break-all font-mono text-sm font-medium">{line.sku}</p>
                  </div>
                  <div className="flex min-w-0 flex-wrap items-center gap-2 pl-0 md:pl-11">
                    <Input
                      aria-label={`Exchange quantity of ${line.sku}`}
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
                    <p className="text-xs text-muted-foreground">{line.eligible} still eligible</p>
                  </div>
                </div>
              );
            })
          )}
          <p className="text-xs text-muted-foreground">{units} unit(s) selected. The new order is created on the next screen.</p>
        </form>
      </ResponsiveDialog>
    </>
  );
}
