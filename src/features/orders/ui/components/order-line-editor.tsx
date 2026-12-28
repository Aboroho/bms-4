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
import { FieldError, FieldRow } from '@/components/shared/form-field';
import { OrderProductPicker, type PickedOrderLine } from '@/features/orders/ui/components//order-product-picker';
import { sellableSelectionInputFor } from '@/features/orders/ui/components/order-picker-shared';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { PreviewableImage } from '@/components/shared/image-preview';
import { updateOrderLinesAction } from '@/features/orders/server/actions';
import { orderCatalogueFilterOptionsAction, orderProductDetailAction } from '@/features/orders/server/picker.actions';
import type { PickerProduct } from '@/features/orders/application/queries/picker';
import { reachableValueIds, resolveSelectionAfterChange } from '@/features/catalogue/domain/variant-selection';
import { GENERIC_FIELD_ERROR, labelForField } from '@/lib/forms/action-error';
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
  /**
   * Owning catalogue product, when the order-detail projection carries it
   * (older cached aggregates lack it). Lets the editor load the product's
   * axes lazily and offer in-place attribute editing on existing lines.
   * Optional so callers that cannot supply it keep working unchanged.
   */
  productId?: string | null;
  /** The line variant's structured attribute selection (attributeId → valueId). */
  attributeSelection?: Record<string, string> | null;
  /** Historical attribute value labels, shown as chips when no live detail loads. */
  attributeValues?: string[];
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
  /*
   * Server rejections are shown beside the control that caused them, not
   * only in the banner: top-level fields by schema path (`deliveryCharge`,
   * `orderDiscountValue`, `reason`) and line fields by the line's stable
   * variant key (`lines.2.quantity` at save time becomes the error of the
   * third row, wherever it is rendered). Anything that cannot be attached
   * to a visible control stays in the banner, spelled out.
   */
  const [fieldErrors, setFieldErrors] = React.useState<Record<string, string>>({});
  const [lineFieldErrors, setLineFieldErrors] = React.useState<Record<string, Record<string, string>>>({});

  const clearFieldError = (path: string) =>
    setFieldErrors((current) => {
      if (!(path in current)) return current;
      const next = { ...current };
      delete next[path];
      return next;
    });
  const clearLineFieldError = (variantId: string, field: string) =>
    setLineFieldErrors((current) => {
      const lineErrors = current[variantId];
      if (!lineErrors?.[field]) return current;
      const nextLine = { ...lineErrors };
      delete nextLine[field];
      return { ...current, [variantId]: nextLine };
    });

  // Hooks must run before the early return below: `canEdit` is decided by the
  // server-rendered tab, and a conditional hook makes React throw (or silently
  // misalign state) the moment that flag ever flips between renders.
  /*
   * Product detail (axes + variants) per distinct product on the open lines,
   * loaded lazily through the picker's own detail action — once per product
   * for the editor's mounted session, cached here so reopening the modal or
   * switching attributes back and forth costs no requests. A failed (or
   * no-longer-active) lookup marks the product unavailable: its lines keep
   * their current SKU, snapshot chips and prices, stay saveable unchanged,
   * and simply report attribute editing as unavailable.
   */
  const [detailByProduct, setDetailByProduct] = React.useState<Record<string, PickerProduct>>({});
  const [unavailableProducts, setUnavailableProducts] = React.useState<ReadonlySet<string>>(new Set());
  const detailRequestedRef = React.useRef<Set<string>>(new Set());
  const detailIdsKey = open
    ? [...new Set(lines.map((line) => line.productId).filter((id): id is string => Boolean(id)))].sort().join(',')
    : '';
  React.useEffect(() => {
    if (!detailIdsKey) return;
    for (const productId of detailIdsKey.split(',')) {
      if (detailRequestedRef.current.has(productId)) continue;
      detailRequestedRef.current.add(productId);
      void orderProductDetailAction(productId)
        .then((result) => {
          if (result.ok && result.data) {
            setDetailByProduct((current) => ({ ...current, [productId]: result.data! }));
          } else {
            setUnavailableProducts((current) => new Set(current).add(productId));
          }
        })
        .catch(() => {
          setUnavailableProducts((current) => new Set(current).add(productId));
        });
    }
  }, [detailIdsKey]);

  /**
   * The selectable-axis selection a line currently represents: its stored
   * selection, completed from the loaded product detail (the variant the
   * line's stock item names one value per axis). A retired variant that no
   * longer appears in the detail yields whatever was stored, so its values
   * stay visible instead of being silently swapped for another SKU.
   */
  const selectionForLine = React.useCallback(
    (line: PickedOrderLine): Record<string, string> => {
      const stored = line.attributeSelection ?? {};
      const product = line.productId ? detailByProduct[line.productId] : undefined;
      if (!product) return stored;
      const variant =
        product.variants.find((candidate) => candidate.stockItemId === line.stockItemId) ??
        product.variants.find((candidate) => candidate.id === line.variantId);
      if (!variant) return stored;
      const selection: Record<string, string> = { ...stored };
      for (const axis of product.axes) {
        if (selection[axis.attributeId]) continue;
        const hit = axis.values.find((value) => variant.attributeValueIds.includes(value.id));
        if (hit) selection[axis.attributeId] = hit.id;
      }
      return selection;
    },
    [detailByProduct],
  );

  /**
   * Edits one selectable attribute of an existing editor line in place,
   * through the exact rules the order form uses (`useOrderLineSelection`):
   * the shared resolver repairs dependent axes, quantity and the line
   * discount survive, and landing on a variant another line already holds
   * merges the quantities into that line (its price/discount semantics win)
   * instead of leaving duplicate lines. Saving still sends only the resolved
   * stockItemId through `updateOrderLinesAction`, where the server
   * revalidates stock, editability, version and permissions.
   */
  const changeLineAttribute = (key: string, attributeId: string, valueId: string) => {
    const line = lines.find((candidate) => candidate.variantId === key);
    if (!line?.productId) return;
    const product = detailByProduct[line.productId];
    if (!product || product.axes.length === 0) return;
    const selection = selectionForLine(line);
    if (selection[attributeId] === valueId) return;
    const resolved = resolveSelectionAfterChange(sellableSelectionInputFor(product), selection, attributeId, valueId);
    if (!resolved) {
      toast.error('That combination is not available. The line was left unchanged.');
      return;
    }
    const variant = product.variants.find((candidate) => candidate.id === resolved.variant.id);
    if (!variant?.stockItemId) {
      toast.error('That combination is not available. The line was left unchanged.');
      return;
    }
    if (variant.stockItemId === line.stockItemId) return;

    const duplicate = lines.find((candidate) => candidate.variantId !== key && candidate.stockItemId === variant.stockItemId);
    if (duplicate) {
      setLines(
        lines
          .filter((candidate) => candidate.variantId !== key)
          .map((candidate) =>
            candidate.variantId === duplicate.variantId ? { ...candidate, quantity: candidate.quantity + line.quantity } : candidate,
          ),
      );
      toast.success(`${variant.sku} is already in the order — quantities combined into one line.`);
      return;
    }

    const chips = product.axes
      .map((axis) => axis.values.find((value) => value.id === resolved.selection[axis.attributeId])?.value)
      .filter((value): value is string => Boolean(value));
    setLines(
      lines.map((candidate) =>
        candidate.variantId === key
          ? {
              ...candidate,
              variantId: variant.id,
              stockItemId: variant.stockItemId!,
              sku: variant.sku,
              variantLabel: variant.label === 'Default' ? null : variant.label,
              imageUrl: variant.imageUrl ?? product.imageUrl,
              chips,
              productId: product.id,
              attributeSelection: resolved.selection,
              listPrice: variant.sellingPrice,
              unitPrice: variant.unitPrice,
            }
          : candidate,
      ),
    );
  };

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
    setFieldErrors({});
    setLineFieldErrors({});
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
      // Inline beside the reason control, not only in the banner.
      setFieldErrors((current) => ({
        ...current,
        reason: 'This restricted order edit needs a reason of at least 5 characters.',
      }));
      setError(null);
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
      /*
       * Route every server error: a path naming a visible control (top-level
       * field or a `lines.<index>.<field>` entry) is rendered beside that
       * control and named in the banner as `Label: message`; errors that
       * cannot be put beside a control are spelled out verbatim. The generic
       * "Please fix the highlighted fields" is used only when literally no
       * error text exists anywhere.
       */
      const nextFieldErrors: Record<string, string> = {};
      const nextLineErrors: Record<string, Record<string, string>> = {};
      const named: string[] = [];
      for (const [path, messages] of Object.entries(result.fieldErrors ?? {})) {
        const message = (Array.isArray(messages) ? messages[0] : messages) ?? 'is not valid';
        const lineMatch = /^lines\.(\d+)\.(\w+)$/.exec(path) || /^lines\.(\d+)$/.exec(path);
        const lineIndex = lineMatch ? Number(lineMatch[1]) : -1;
        const line = lineIndex >= 0 ? lines[lineIndex] : undefined;
        const lineField = lineMatch?.[2];
        if (line && lineField) {
          nextLineErrors[line.variantId] = { ...nextLineErrors[line.variantId], [lineField]: message };
          named.push(`${labelForField(lineField)} — line ${lineIndex + 1}: ${message}`);
          continue;
        }
        if (line && !lineField) {
          named.push(`Line ${lineIndex + 1}: ${message}`);
          continue;
        }
        if (VISIBLE_FIELDS.includes(path)) {
          nextFieldErrors[path] = message;
          named.push(`${labelForField(path)}: ${message}`);
          continue;
        }
        named.push(message);
      }
      setFieldErrors(nextFieldErrors);
      setLineFieldErrors(nextLineErrors);
      const summary = named.join(' ');
      if (summary) {
        setError(summary);
      } else if (result.error && result.error !== GENERIC_FIELD_ERROR) {
        // No field detail at all: the server's own sentence is the message.
        setError(result.error);
      } else {
        setError(GENERIC_FIELD_ERROR);
      }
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

          <FieldError id="edit-lines" message={fieldErrors.lines} />

          <ul className="divide-y rounded-lg border">
            {lines.map((line) => {
              const product = line.productId ? detailByProduct[line.productId] : undefined;
              const editors = product && product.axes.length > 0 ? product : null;
              const editorsUnavailable = Boolean(line.productId) && !product && unavailableProducts.has(line.productId!);
              const selection = editors ? selectionForLine(line) : null;
              const lineErrors = lineFieldErrors[line.variantId];
              return (
              <li key={line.variantId} className="space-y-2 p-2.5">
                <div className="flex items-center gap-2.5">
                  <PreviewableImage
                    src={line.imageUrl}
                    alt={`${line.sku} image`}
                    className="size-10 shrink-0 rounded border"
                    placeholder={<PackageSearch className="size-4" aria-hidden />}
                  />
                  <div className="min-w-0 flex-1">
                    {/* The SKU is the line's primary identifier here; the
                        product title is not shown. Variant details (label and
                        attribute chips) stay as secondary identification —
                        unless live attribute editors are showing, in which
                        case the chips below carry the same information as
                        controls. */}
                    <p className="break-all font-mono text-sm font-semibold leading-snug">{line.sku}</p>
                    {editors ? null : (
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
                    )}
                  </div>
                  <span className="flex shrink-0 flex-col items-end">
                    <span className="text-xs tabular-nums text-muted-foreground">{formatMoney(line.unitPrice)}</span>
                    <FieldError id={`edit-unit-price-${line.variantId}`} message={lineErrors?.unitPrice} />
                  </span>
                  <div className="flex shrink-0 items-start gap-1">
                    <span className="flex flex-col">
                      <Input
                        value={line.quantity}
                        onChange={(event) => {
                          clearLineFieldError(line.variantId, 'quantity');
                          setLines((current) =>
                            current.map((entry) =>
                              entry.variantId === line.variantId
                                ? { ...entry, quantity: Math.max(1, Number(event.target.value.replace(/[^\d]/g, '')) || 1) }
                                : entry,
                            ),
                          );
                        }}
                        inputMode="numeric"
                        className="h-8 min-h-8 w-12 px-1 text-center text-sm tabular-nums md:min-h-8 md:text-sm"
                        aria-label={`Quantity for ${line.sku}`}
                        aria-invalid={lineErrors?.quantity ? true : undefined}
                        aria-describedby={lineErrors?.quantity ? `edit-quantity-${line.variantId}-error` : undefined}
                      />
                      <FieldError id={`edit-quantity-${line.variantId}`} message={lineErrors?.quantity} />
                    </span>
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
                {editors && selection ? (
                  /* Attribute selectors share the line's row while it has room
                     for them (each cell flexes from a comfortable minimum);
                     a selector that wraps onto its own row grows to the full
                     row width, with its select control stretching to match —
                     never squeezed, clipped or intrinsic-width. */
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 pl-12">
                    {editors.axes.map((axis) => {
                      // The order form's in-place rule, with its Select
                      // presentation: a value is offered when some real
                      // active sellable variant carries it; choosing it
                      // repairs the dependent axes through the shared
                      // resolver, so an impossible combination can never be
                      // landed on. Values no sellable variant carries are
                      // not offered, and the line's current value always
                      // remains an option — even if its variant retired.
                      const reachable = reachableValueIds(sellableSelectionInputFor(editors), {}, axis.attributeId);
                      const currentId = selection[axis.attributeId] ?? '';
                      const options = axis.values.filter((value) => reachable.has(value.id) || value.id === currentId);
                      return (
                        <div key={axis.attributeId} className="flex min-w-0 flex-[1_1_10rem] items-center gap-1.5">
                          <span className="shrink-0 text-xs font-medium text-muted-foreground">{axis.name}</span>
                          <Select
                            value={currentId}
                            onValueChange={(value) => changeLineAttribute(line.variantId, axis.attributeId, value)}
                            disabled={options.length === 0}
                          >
                            <SelectTrigger className="h-8 min-w-0 flex-1 px-2 text-xs" aria-label={`${axis.name} for ${line.sku}`}>
                              <SelectValue placeholder="Select" />
                            </SelectTrigger>
                            <SelectContent>
                              {options.map((option) => (
                                <SelectItem key={option.id} value={option.id}>
                                  {option.value}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </div>
                      );
                    })}
                  </div>
                ) : editorsUnavailable ? (
                  <p className="pl-12 text-xs text-muted-foreground">Attribute editing is unavailable for this item.</p>
                ) : null}
                <div className="flex flex-wrap items-center gap-2 pl-12 text-xs">
                  <label className="flex items-center gap-1 text-muted-foreground">
                    Line discount
                    <Input
                      value={line.discountValue ?? ''}
                      onChange={(event) => {
                        clearLineFieldError(line.variantId, 'discountValue');
                        clearLineFieldError(line.variantId, 'discountType');
                        const rawValue = event.target.value.replace(/[^\d.]/g, '');
                        setLines((current) =>
                          current.map((entry) => {
                            if (entry.variantId !== line.variantId) return entry;
                            /*
                             * Keep the pair coherent: a value without a type
                             * can never price (and persisted as-is is an
                             * invalid discount), so typing on a discount-free
                             * line adopts FIXED — the same default this
                             * editor's order-level discount uses, there being
                             * no per-line type control here — and clearing
                             * the value drops the type back to null.
                             */
                            return {
                              ...entry,
                              discountValue: rawValue || null,
                              discountType: rawValue ? (entry.discountType ?? 'FIXED') : null,
                            };
                          }),
                        );
                      }}
                      inputMode="decimal"
                      placeholder="0.00"
                      className="h-8 w-20 text-right tabular-nums"
                      aria-label={`Discount for ${line.sku}`}
                      aria-invalid={lineErrors?.discountValue || lineErrors?.discountType ? true : undefined}
                      aria-describedby={
                        lineErrors?.discountValue || lineErrors?.discountType
                          ? `edit-discount-${line.variantId}-error`
                          : undefined
                      }
                    />
                  </label>
                  <FieldError
                    id={`edit-discount-${line.variantId}`}
                    message={lineErrors?.discountValue ?? lineErrors?.discountType}
                  />
                  <span className="ml-auto font-medium tabular-nums">
                    {formatMoney(priceOrder({ lines: [{ ...line, quantity: line.quantity }] }).lines[0]?.lineTotal ?? '0')}
                  </span>
                </div>
              </li>
              );
            })}
          </ul>

          <FieldRow className="gap-2">
            {!inStore ? (
              <label className="space-y-1 text-xs">
                <span className="font-medium">Delivery charge (৳)</span>
                <Input
                  value={delivery}
                  inputMode="decimal"
                  onChange={(event) => {
                    clearFieldError('deliveryCharge');
                    setDelivery(event.target.value.replace(/[^\d.]/g, ''));
                  }}
                  placeholder="0.00"
                  className="h-8 text-right tabular-nums"
                  aria-invalid={fieldErrors.deliveryCharge ? true : undefined}
                  aria-describedby={fieldErrors.deliveryCharge ? 'edit-delivery-charge-error' : undefined}
                />
                <FieldError id="edit-delivery-charge" message={fieldErrors.deliveryCharge} />
              </label>
            ) : null}
            <label className="space-y-1 text-xs">
              <span className="font-medium">Order discount</span>
              <div className="flex gap-1">
                <Input
                  value={discountValue}
                  inputMode="decimal"
                  onChange={(event) => {
                    clearFieldError('orderDiscountValue');
                    clearFieldError('orderDiscountType');
                    setDiscountValue(event.target.value.replace(/[^\d.]/g, ''));
                  }}
                  placeholder="0.00"
                  className="h-8 flex-1 text-right tabular-nums"
                  aria-invalid={fieldErrors.orderDiscountValue || fieldErrors.orderDiscountType ? true : undefined}
                  aria-describedby={
                    fieldErrors.orderDiscountValue || fieldErrors.orderDiscountType ? 'edit-order-discount-error' : undefined
                  }
                />
                <select
                  value={discountType}
                  onChange={(event) => {
                    clearFieldError('orderDiscountType');
                    clearFieldError('orderDiscountValue');
                    setDiscountType(event.target.value as 'FIXED' | 'PERCENT');
                  }}
                  className="h-8 rounded-md border bg-background px-1.5 text-xs"
                  aria-label="Discount type"
                >
                  <option value="FIXED">৳</option>
                  <option value="PERCENT">%</option>
                </select>
              </div>
              <FieldError
                id="edit-order-discount"
                message={fieldErrors.orderDiscountValue ?? fieldErrors.orderDiscountType}
              />
            </label>
          </FieldRow>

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

          {/* The restricted-edit reason is the LAST section of the form,
              immediately before the dialog footer: staff finish reviewing the
              lines and the money first, then explain the correction. */}
          <label className="block space-y-1.5 text-xs font-medium">
            <span>{requiresReason ? 'Reason for this restricted edit (required)' : 'Reason (optional)'}</span>
            <Textarea
              value={reason}
              onChange={(event) => {
                clearFieldError('reason');
                setReason(event.target.value);
              }}
              rows={2}
              maxLength={500}
              placeholder={requiresReason ? 'Why are the order lines being corrected?' : 'Optional note explaining this change'}
              aria-invalid={fieldErrors.reason ? true : undefined}
              aria-describedby={fieldErrors.reason ? 'edit-reason-error' : undefined}
            />
            <FieldError id="edit-reason" message={fieldErrors.reason} />
          </label>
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
    // The order line's own id keys the editor row until an attribute change
    // re-keys it onto the catalogue variant (the order form's convention).
    variantId: line.id,
    stockItemId: line.stockItemId,
    sku: line.sku,
    productTitle: line.productTitle,
    variantLabel: line.variantLabel,
    imageUrl: line.imageUrl,
    // Historical snapshot labels stand in as chips until (or unless) live
    // attribute editors replace them.
    chips: line.attributeValues ?? [],
    productId: line.productId ?? null,
    attributeSelection: line.attributeSelection ?? null,
    unitPrice: line.unitPrice,
    listPrice: line.listPrice,
    quantity: line.quantity,
    discountType: line.discountType,
    discountValue: line.discountValue,
  };
}
