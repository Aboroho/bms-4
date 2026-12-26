'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { AlertTriangle, Check, PackageSearch, Pencil, Plus, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Textarea } from '@/components/ui/textarea';
import { ResponsiveDialog } from '@/components/shared/responsive-dialog';
import { OrderProductPicker, type PickedOrderLine } from '@/features/orders/ui/components//order-product-picker';
import { updateOrderLinesAction } from '@/features/orders/server/actions';
import { orderCatalogueFilterOptionsAction } from '@/features/orders/server/picker.actions';
import { actionErrorMessage } from '@/lib/forms/action-error';
import { payableAfterAdvance, priceOrder } from '@/features/orders/domain/pricing';
import { formatMoney } from '@/lib/money';
import { generateIdempotencyKey } from '@/lib/utils';
import { COMPACT_ICON_ACTION_CLASS } from '@/features/inventory/ui/components/inventory-indicators';

/** Fields this editor renders a control for; anything else is a hidden-field failure. */
const VISIBLE_FIELDS = ['lines', 'deliveryCharge', 'orderDiscountValue', 'reason'];

export type EditableLine = {
  id: string;
  stockItemId: string;
  sku: string;
  productTitle: string;
  variantLabel: string | null;
  imageUrl: string | null;
  quantity: number;
  unitPrice: string;
  listPrice: string;
  discountType: 'FIXED' | 'PERCENT' | null;
  discountValue: string | null;
};

/**
 * Change what is on an order without reopening the whole order form.
 *
 * Adding one line used to mean leaving the order, loading the full edit form and
 * re-entering everything — a long trip for a customer who just wants one more
 * pair added. This drawer works on the lines only and saves through its own
 * focused line-edit action, so stock reservations and pricing are reconciled
 * exactly as the big form would, while the customer, delivery details and notes
 * are never touched. Sending the whole order payload also meant the full update
 * schema demanded a delivery address and district, which a counter sale
 * legitimately does not have.
 */
export function OrderLineEditor({
  orderId,
  version,
  lines: initialLines,
  inStore,
  deliveryCharge,
  orderDiscountType,
  orderDiscountValue,
  amountPaid,
  canEdit,
  requiresReason = false,
  categories: preloadCategories,
  brands: preloadBrands,
  storeId,
  customer,
  notes,
}: {
  orderId: string;
  version: number;
  lines: EditableLine[];
  inStore: boolean;
  deliveryCharge: string;
  orderDiscountType: 'FIXED' | 'PERCENT' | null;
  orderDiscountValue: string | null;
  amountPaid: string | null;
  canEdit: boolean;
  requiresReason?: boolean;
  /**
   * Optional — preferred to omit. When absent (the order-detail page), the
   * editor loads the picker's category/brand filters itself when it opens,
   * via `orderCatalogueFilterOptionsAction`, instead of making every
   * page render pay for them. Callers that already hold the lists (the
   * order form) may pass them through.
   */
  categories?: Array<{ id: string; name: string }>;
  brands?: Array<{ id: string; name: string }>;
  storeId: string;
  /**
   * Still accepted so every existing call site keeps working, but no longer
   * sent anywhere: the line editor now calls the focused line-edit action,
   * which leaves the customer, delivery details and both notes exactly as they
   * are persisted instead of re-submitting them.
   */
  customer?: { name: string; phone: string; altPhone: string | null; address: string; district: string; upazila: string | null; note: string | null };
  notes?: { internal: string | null; courier: string | null };
}) {
  void customer;
  void notes;
  const router = useRouter();
  const [open, setOpen] = React.useState(false);
  const [pickerOpen, setPickerOpen] = React.useState(false);
  const [lines, setLines] = React.useState<PickedOrderLine[]>(() => initialLines.map(toPicked));
  // Delivery and discount are the two levers that change the total without
  // touching what is in the box, so they belong in the same "what does this cost"
  // panel rather than a separate screen.
  const [delivery, setDelivery] = React.useState(deliveryCharge);
  const [discountType, setDiscountType] = React.useState<'FIXED' | 'PERCENT'>(orderDiscountType ?? 'FIXED');
  const [discountValue, setDiscountValue] = React.useState(orderDiscountValue ?? '');
  const [pending, setPending] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [reason, setReason] = React.useState('');

  // Hooks must run before the early return below: `canEdit` is decided by the
  // server-rendered tab, and a conditional hook makes React throw (or silently
  // misalign state) the moment that flag ever flips between renders.
  const [filterOptions, setFilterOptions] = React.useState<{
    categories: Array<{ id: string; name: string }>;
    brands: Array<{ id: string; name: string }>;
  } | null>(null);
  const categories = filterOptions?.categories ?? preloadCategories ?? [];
  const brands = filterOptions?.brands ?? preloadBrands ?? [];

  if (!canEdit) return null;

  const openEditor = () => {
    // Load the picker's category/brand filters on first open only; failures
    // leave the picker with an empty filter list rather than blocking edits.
    if (!filterOptions && !preloadCategories) {
      void orderCatalogueFilterOptionsAction().then((result) => {
        if (result.ok) setFilterOptions(result.data);
      });
    }
    setLines(initialLines.map(toPicked));
    setDelivery(deliveryCharge);
    setDiscountType(orderDiscountType ?? 'FIXED');
    setDiscountValue(orderDiscountValue ?? '');
    setError(null);
    setReason('');
    setOpen(true);
  };

  const totals = priceOrder({
    lines: lines.map((line) => ({
      quantity: line.quantity,
      unitPrice: line.unitPrice,
      discountType: line.discountType,
      discountValue: line.discountValue,
    })),
    deliveryCharge: delivery || '0',
    orderDiscountType: discountValue ? discountType : null,
    orderDiscountValue: discountValue || null,
  });
  const due = payableAfterAdvance({ customerCollectable: totals.customerCollectable, amountPaid });

  const save = async () => {
    if (lines.length === 0) {
      setError('An order needs at least one line. Cancel the order instead.');
      return;
    }
    if (requiresReason && reason.trim().length < 5) {
      setError('This restricted order edit needs a reason of at least 5 characters.');
      return;
    }
    setPending(true);
    setError(null);
    /*
     * Only what this form actually shows: the lines, the delivery charge, the
     * order discount and the reason. Customer details, the delivery address and
     * both notes are deliberately absent — the command keeps whatever is already
     * persisted, so a line-only edit can neither fail on a field that is not on
     * screen nor blank one. An in-store order legitimately has no address or
     * district, and used to be rejected here for exactly that reason.
     */
    const result = await updateOrderLinesAction({
      orderId,
      expectedVersion: version,
      lines: lines.map((line) => ({
        stockItemId: line.stockItemId,
        quantity: line.quantity,
        unitPrice: line.unitPrice,
        discountType: line.discountType,
        discountValue: line.discountValue,
      })),
      deliveryCharge: inStore ? '0' : delivery || '0',
      orderDiscountType: discountValue ? discountType : null,
      orderDiscountValue: discountValue || null,
      reason: reason.trim() || null,
      idempotencyKey: generateIdempotencyKey(),
    });
    setPending(false);
    if (!result.ok) {
      /*
       * "Please fix the highlighted fields" is a lie when the rejected field is
       * not part of this form. Name what the server actually objected to
       * instead, so the message can be acted on.
       */
      setError(actionErrorMessage(result, VISIBLE_FIELDS));
      return;
    }
    toast.success('Items updated.');
    setOpen(false);
    router.refresh();
  };

  return (
    <>
      <Button type="button" size="sm" variant="soft" className="gap-1" onClick={openEditor}>
        <Pencil className="size-3.5" /> Edit items
      </Button>

      <ResponsiveDialog mobileDefaultHeight={0.78}
        open={open}
        onOpenChange={setOpen}
        title="Edit items"
        description={requiresReason
          ? 'A reason is required for this restricted edit after dispatch, courier booking, or settlement. Line changes reconcile inventory but never rewrite the courier booking.'
          : 'Add, remove or change the quantity. Saving re-prices the order and reconciles stock reservations.'}
        maxWidth="max-w-2xl"
        className="flex flex-col"
        footer={
          <>
            <Button type="button" variant="outline" onClick={() => setOpen(false)} disabled={pending}>
              Close
            </Button>
            <Button type="button" onClick={() => void save()} loading={pending} disabled={pending || lines.length === 0 || (requiresReason && reason.trim().length < 5)}>
              <Check className="size-4" /> Save items
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <p className="text-xs text-muted-foreground">
              {lines.length} {lines.length === 1 ? 'line' : 'lines'} · {lines.reduce((total, line) => total + line.quantity, 0)} units
            </p>
            <Button type="button" size="sm" variant="secondary" onClick={() => setPickerOpen(true)}>
              <Plus className="size-4" /> Add item
            </Button>
          </div>

          {error ? (
            <p className="rounded-md border border-destructive/40 bg-destructive/5 px-2.5 py-2 text-xs text-destructive" role="alert">
              {error}
            </p>
          ) : null}

          {requiresReason ? (
            <label className="block space-y-1.5 text-xs font-medium">
              <span>Reason for this restricted edit (required)</span>
              <Textarea value={reason} onChange={(event) => setReason(event.target.value)} rows={2} maxLength={500} placeholder="Why are the order lines being corrected?" />
            </label>
          ) : null}

          <ul className="divide-y rounded-lg border">
            {lines.map((line) => (
              <li key={line.variantId} className="space-y-2 p-2.5">
                <div className="flex items-center gap-2.5">
                  {line.imageUrl ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={line.imageUrl} alt="" className="size-10 shrink-0 rounded border object-cover" />
                  ) : (
                    <span className="flex size-10 shrink-0 items-center justify-center rounded border bg-muted text-muted-foreground">
                      <PackageSearch className="size-4" aria-hidden />
                    </span>
                  )}
                  <div className="min-w-0 flex-1">
                    {/* The SKU is the line's primary identifier here; the
                        product title is not shown. Variant details (label and
                        attribute chips) stay as secondary identification. */}
                    <p className="break-all font-mono text-sm font-semibold leading-snug">{line.sku}</p>
                    <p className="flex flex-wrap items-center gap-1">
                      {line.variantLabel ? (
                        <span className="break-words text-xs text-muted-foreground">{line.variantLabel}</span>
                      ) : null}
                      {line.chips.map((chip) => (
                        <Badge key={chip} variant="secondary" className="text-xs">
                          {chip}
                        </Badge>
                      ))}
                    </p>
                  </div>
                  <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{formatMoney(line.unitPrice)}</span>
                  <div className="flex shrink-0 items-center gap-1">
                    <Input
                      value={line.quantity}
                      onChange={(event) =>
                        setLines((current) =>
                          current.map((entry) =>
                            entry.variantId === line.variantId
                              ? { ...entry, quantity: Math.max(1, Number(event.target.value.replace(/[^\d]/g, '')) || 1) }
                              : entry,
                          ),
                        )
                      }
                      inputMode="numeric"
                      className="h-8 min-h-8 w-12 px-1 text-center text-sm tabular-nums md:min-h-8 md:text-sm"
                      aria-label={`Quantity for ${line.sku}`}
                    />
                    <Button
                      type="button"
                      size="icon-sm"
                      variant="ghost"
                      className={`${COMPACT_ICON_ACTION_CLASS} text-muted-foreground hover:text-destructive`}
                      onClick={() => setLines((current) => current.filter((entry) => entry.variantId !== line.variantId))}
                      aria-label={`Remove ${line.sku}`}
                    >
                      <Trash2 className="size-3.5" />
                    </Button>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2 pl-12 text-xs">
                  <label className="flex items-center gap-1 text-muted-foreground">
                    Line discount
                    <Input
                      value={line.discountValue ?? ''}
                      onChange={(event) =>
                        setLines((current) =>
                          current.map((entry) =>
                            entry.variantId === line.variantId
                              ? { ...entry, discountValue: event.target.value.replace(/[^\d.]/g, '') || null }
                              : entry,
                          ),
                        )
                      }
                      inputMode="decimal"
                      placeholder="0.00"
                      className="h-8 w-20 text-right tabular-nums"
                      aria-label={`Discount for ${line.sku}`}
                    />
                  </label>
                  <span className="ml-auto font-medium tabular-nums">
                    {formatMoney(priceOrder({ lines: [{ ...line, quantity: line.quantity }] }).lines[0]?.lineTotal ?? '0')}
                  </span>
                </div>
              </li>
            ))}
          </ul>

          <div className="grid gap-2 sm:grid-cols-2">
            {!inStore ? (
              <label className="space-y-1 text-xs">
                <span className="font-medium">Delivery charge (৳)</span>
                <Input
                  value={delivery}
                  inputMode="decimal"
                  onChange={(event) => setDelivery(event.target.value.replace(/[^\d.]/g, ''))}
                  placeholder="0.00"
                  className="h-8 text-right tabular-nums"
                />
              </label>
            ) : null}
            <label className="space-y-1 text-xs">
              <span className="font-medium">Order discount</span>
              <div className="flex gap-1">
                <Input
                  value={discountValue}
                  inputMode="decimal"
                  onChange={(event) => setDiscountValue(event.target.value.replace(/[^\d.]/g, ''))}
                  placeholder="0.00"
                  className="h-8 flex-1 text-right tabular-nums"
                />
                <select
                  value={discountType}
                  onChange={(event) => setDiscountType(event.target.value as 'FIXED' | 'PERCENT')}
                  className="h-8 rounded-md border bg-background px-1.5 text-xs"
                  aria-label="Discount type"
                >
                  <option value="FIXED">৳</option>
                  <option value="PERCENT">%</option>
                </select>
              </div>
            </label>
          </div>

          <div className="space-y-1 rounded-lg border bg-muted/30 p-2.5 text-xs">
            <div className="flex justify-between">
              <span className="text-muted-foreground">Items</span>
              <span className="tabular-nums">{formatMoney(totals.grossAmount.minus(totals.lineDiscountTotal))}</span>
            </div>
            {totals.orderDiscountAmount.greaterThan(0) ? (
              <div className="flex justify-between">
                <span className="text-muted-foreground">Order discount</span>
                <span className="tabular-nums">−{formatMoney(totals.orderDiscountAmount)}</span>
              </div>
            ) : null}
            <div className="flex justify-between">
              <span className="text-muted-foreground">Delivery charge</span>
              <span className="tabular-nums">{formatMoney(totals.deliveryCharge)}</span>
            </div>
            <div className="flex justify-between border-t pt-1 font-semibold">
              <span>Customer pays</span>
              <span className="tabular-nums">{formatMoney(totals.customerCollectable)}</span>
            </div>
            {due.lessThan(totals.customerCollectable) ? (
              <div className="flex justify-between text-muted-foreground">
                <span>Collect after advance</span>
                <span className="tabular-nums">{formatMoney(due)}</span>
              </div>
            ) : null}
          </div>

          {!inStore ? (
            <p className="flex items-start gap-1.5 text-xs text-muted-foreground">
              <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-warning" aria-hidden />
              Lines added beyond available stock make the order a pre-order: nothing is booked until the units arrive, and it cannot advance to dispatch while a line is short.
            </p>
          ) : null}
        </div>
      </ResponsiveDialog>

      <OrderProductPicker
        open={pickerOpen}
        onOpenChange={setPickerOpen}
        storeId={storeId}
        channel={inStore ? 'IN_STORE' : 'FACEBOOK'}
        lines={lines}
        onLinesChange={setLines}
        categories={categories}
        brands={brands}
      />
    </>
  );
}

function toPicked(line: EditableLine): PickedOrderLine {
  return {
    variantId: line.id,
    stockItemId: line.stockItemId,
    sku: line.sku,
    productTitle: line.productTitle,
    variantLabel: line.variantLabel,
    imageUrl: line.imageUrl,
    chips: [],
    unitPrice: line.unitPrice,
    listPrice: line.listPrice,
    quantity: line.quantity,
    discountType: line.discountType,
    discountValue: line.discountValue,
  };
}
