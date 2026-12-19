'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { toast } from 'sonner';
import type { FormStage } from '@/components/shared/form-stages';
import { focusField } from '@/lib/forms/focus';
import type { OrderDraftLine } from '@/features/orders/ui/components//order-line-table';
import type { PickedOrderLine } from '@/features/orders/ui/components//order-product-picker';
import type { ScannedVariantResult } from '@/features/pos/server';
import { createOrderAction, updateOrderAction } from '@/features/orders/server/actions';
import { orderPickerAvailabilityAction } from '@/features/orders/server/picker.actions';
import { pendingOrdersAction } from '@/features/customers/server/actions';
import type { PendingOrderMatch } from '@/features/customers/server';
import { createExchangeOrderAction } from '@/features/returns/server/actions';
import type { CustomerMatch } from '@/features/customers/server';
import { formatMoney, dec } from '@/lib/money';
import { toDateInputValue } from '@/lib/dates';
import { isFutureBusinessDate } from '@/features/orders/domain/hold-until';
import { priceOrder } from '@/features/orders/domain/pricing';
import { canonicalDistrict, isUpazilaOf } from '@/lib/geo/bd-locations';
import { generateIdempotencyKey } from '@/lib/utils';

import {
  formSchema,
  type FormValues,
  type OrderFormProps,
} from '@/features/orders/ui/forms/order-form-schema';

export function useOrderForm({
  stores,
  activeStoreId,
  initial,
  exchange,
  categories = [],
  brands = [],
  canPrintInvoice = false,
  requiresEditReason = false,
}: OrderFormProps) {
  const router = useRouter();
  const isEdit = Boolean(initial);
  const [editReason, setEditReason] = React.useState('');
  const [lines, setLines] = React.useState<OrderDraftLine[]>(initial?.lines ?? []);
  // Spec 10.2: the exchange form starts empty — the new items are chosen here.
  const exchangeDefaults = exchange
    ? {
        storeId: exchange.storeId,
        channel: exchange.channel,
      }
    : null;
  // The picker owns variant identity; the table owns the money. Keeping both in
  // sync means reopening the picker always shows the real quantities.
  const [picked, setPicked] = React.useState<PickedOrderLine[]>(
    (initial?.lines ?? []).map((line) => ({
      variantId: line.key,
      stockItemId: line.stockItemId,
      sku: line.sku,
      productTitle: line.title,
      variantLabel: line.variantLabel,
      imageUrl: line.imageUrl,
      chips: line.chips,
      unitPrice: line.unitPrice,
      listPrice: line.listPrice,
      quantity: Number(line.quantity) || 1,
    })),
  );
  /*
   * Real per-store availability, reported by the picker as it fetches. It used to
   * be a state variable that was never written to, so `available[x] ?? 0` said
   * every line had no stock: every line rendered "Pre-order, short by N" and the
   * order looked like a pre-order no matter what was on the shelf.
   */
  const [available, setAvailable] = React.useState<Record<string, number>>({});
  const applyAvailability = React.useCallback((reported: Record<string, number>) => {
    setAvailable((current) => ({ ...current, ...reported }));
  }, []);
  const [pickerOpen, setPickerOpen] = React.useState(false);
  const [scanOpen, setScanOpen] = React.useState(false);
  /*
   * Lines carry the availability they were added with, which is a snapshot. Once
   * the picker reports the real figure, or the chosen store changes, every line
   * tracking that stock item is brought up to date — otherwise a line added
   * before the number loaded would keep claiming to be short.
   */
  React.useEffect(() => {
    setLines((current) => {
      let changed = false;
      const next = current.map((line) => {
        const figure = available[line.stockItemId];
        if (figure === undefined || figure === line.available) return line;
        changed = true;
        return { ...line, available: figure };
      });
      return changed ? next : current;
    });
  }, [available]);
  const [inStoreConfirmed, setInStoreConfirmed] = React.useState(false);
  const [showInStoreDialog, setShowInStoreDialog] = React.useState(false);
  // A second order on the same phone is usually a mistake, occasionally a
  // genuine repeat sale. It is never silent: staff see the open order first.
  const [pendingOrders, setPendingOrders] = React.useState<PendingOrderMatch[] | null>(null);
  const [checkingPending, setCheckingPending] = React.useState(false);
  const [pendingDialogOpen, setPendingDialogOpen] = React.useState(false);
  const [customer, setCustomer] = React.useState({
    id: (initial?.customer.id ?? exchange?.customer.id ?? null) as string | null,
    name: initial?.customer.name ?? exchange?.customer.name ?? '',
    phone: initial?.customer.phone ?? exchange?.customer.phone ?? '',
    altPhone: initial?.customer.altPhone ?? exchange?.customer.altPhone ?? '',
    address: initial?.customer.address ?? exchange?.customer.address ?? '',
    district: initial?.customer.district ?? exchange?.customer.district ?? '',
    upazila: initial?.customer.upazila ?? exchange?.customer.upazila ?? '',
    note: initial?.customer.note ?? exchange?.customer.note ?? '',
    saveCustomer: true,
  });
  // Keep the whole profile (not just its id) so the panel can show *which*
  // customer is attached: name, code and order history, not a bare flag.
  const [selectedCustomer, setSelectedCustomer] = React.useState<CustomerMatch | null>(null);
  const [errors, setErrors] = React.useState<Record<string, string>>({});
  const [serverError, setServerError] = React.useState<string | null>(null);
  const [pending, setPending] = React.useState(false);
  /*
   * Focus is moved after a scroll settles, on a timer. Those timers must not
   * outlive the form: firing one into a page that has already moved on steals
   * focus from whatever the person is doing now (and in tests, closes a popover
   * they just opened). Every scheduled focus is registered here and cancelled on
   * unmount.
   */
  const focusTimers = React.useRef<number[]>([]);
  const scheduleFocus = React.useCallback((field: string, delay: number) => {
    const timer = window.setTimeout(() => focusField(field), delay);
    focusTimers.current.push(timer);
  }, []);
  React.useEffect(
    () => () => {
      for (const timer of focusTimers.current) window.clearTimeout(timer);
      focusTimers.current = [];
    },
    [],
  );
  const [submitIntent, setSubmitIntent] = React.useState<'save' | 'another' | 'save-print'>('save');
  /*
   * The intent is read after an await, when the closure may still hold the value
   * from the render that started the submit. A ref is updated synchronously by
   * the click, so "Save & Create New" cannot be mistaken for "Create" and
   * navigate away from the form it was supposed to clear.
   */
  const intentRef = React.useRef<'save' | 'another' | 'save-print'>('save');
  const chooseIntent = (next: 'save' | 'another' | 'save-print') => {
    intentRef.current = next;
    setSubmitIntent(next);
  };
  /*
   * The status a new order opens in. Only On hold and Pre-order need choosing —
   * everything else starts Pending (or Delivered for a counter sale) — and the
   * choice is deliberately not offered on an in-store sale, where the goods leave
   * the shop and there is nothing to hold or await.
   */
  const [initialStatus, setInitialStatus] = React.useState<'PENDING' | 'PRE_ORDER' | 'ON_HOLD'>('PENDING');
  /** Set only after staff have seen the open-order warning and chosen to proceed. */
  const forceCreateRef = React.useRef(false);
  const [idempotencyKey] = React.useState(() => generateIdempotencyKey());
  const form = useForm<FormValues>({
    resolver: zodResolver(formSchema),
    defaultValues: {
      storeId: exchangeDefaults?.storeId ?? (activeStoreId || stores[0]?.id || ''),
      channel: initial?.channel ?? exchangeDefaults?.channel ?? 'FACEBOOK',
      orderDate: initial?.orderDate ?? toDateInputValue(new Date()),
      holdUntil: initial?.holdUntil ?? '',
      deliveryCharge: initial?.deliveryCharge ?? '',
      orderDiscountType: initial?.orderDiscountType ?? 'FIXED',
      orderDiscountValue: initial?.orderDiscountValue ?? '',
      amountPaid: '',
      internalNote: initial?.internalNote ?? '',
      courierNote: initial?.courierNote ?? '',
    },
  });
  const storeId = form.watch('storeId');

  const totals = React.useMemo(
    () =>
      priceOrder({
        lines: lines.map((line) => ({
          quantity: Number(line.quantity) || 0,
          unitPrice: line.unitPrice || '0',
          discountType: line.discountValue ? line.discountType : null,
          discountValue: line.discountValue || null,
        })),
        deliveryCharge: form.watch('deliveryCharge') || 0,
        orderDiscountType: form.watch('orderDiscountValue') ? form.watch('orderDiscountType') : null,
        orderDiscountValue: form.watch('orderDiscountValue') || null,
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [lines, form.watch('deliveryCharge'), form.watch('orderDiscountValue'), form.watch('orderDiscountType')],
  );

  // Picker -> table. Quantities typed in the table are preserved by key so the
  // two views never fight over the same line.
  const applyPicked = (next: PickedOrderLine[]) => {
    setPicked(next);
    setLines((current) =>
      next.map((pick) => {
        const existing = current.find((line) => line.key === pick.variantId);
        return {
          key: pick.variantId,
          stockItemId: pick.stockItemId,
          sku: pick.sku,
          title: pick.productTitle,
          variantLabel: pick.variantLabel,
          imageUrl: pick.imageUrl,
          chips: pick.chips,
          available: existing?.available ?? available[pick.stockItemId] ?? 0,
          listPrice: pick.listPrice,
          quantity: String(pick.quantity),
          unitPrice: existing?.unitPrice ?? pick.unitPrice,
          discountType: existing?.discountType ?? 'FIXED',
          discountValue: existing?.discountValue ?? '',
        };
      }),
    );
    setErrors((previous) => ({ ...previous, lines: '' }));
  };

  // Table -> picker. Removing or re-quantifying a row must be reflected in the
  // selected-items panel when the picker is reopened.
  const applyLines = (next: OrderDraftLine[]) => {
    setLines(next);
    setErrors((previous) => ({ ...previous, lines: '' }));
    setPicked((current) =>
      next.map((line) => {
        const existing = current.find((pick) => pick.variantId === line.key);
        return {
          variantId: line.key,
          stockItemId: line.stockItemId,
          sku: line.sku,
          productTitle: line.title,
          variantLabel: line.variantLabel,
          imageUrl: line.imageUrl,
          chips: line.chips,
          unitPrice: existing?.unitPrice ?? line.unitPrice,
          listPrice: line.listPrice,
          quantity: Number(line.quantity) || 1,
        };
      }),
    );
  };

  const handleScanAdd = (item: ScannedVariantResult) => {
    // Always record the live availability from the scan lookup.
    setAvailable((current) => ({ ...current, [item.stockItemId]: item.available }));
    const availableUnits = item.available;
    const existingLine = lines.find((line) => line.key === item.variantId);

    if (inStore && availableUnits <= 0) {
      return { ok: false as const, message: `${item.sku} is out of stock at this store and cannot be sold in-store.` };
    }
    const nextQty = (existingLine ? Number(existingLine.quantity) || 0 : 0) + 1;
    if (inStore && nextQty > availableUnits) {
      return { ok: false as const, message: `Only ${availableUnits} available for ${item.sku} at this store. Quantity not increased.` };
    }

    if (existingLine) {
      const nextLines = lines.map((line) => line.key === item.variantId ? { ...line, quantity: String(nextQty), available: availableUnits } : line);
      setLines(nextLines);
      setPicked((current) => {
        const exists = current.find((p) => p.variantId === item.variantId);
        if (exists) return current.map((p) => p.variantId === item.variantId ? { ...p, quantity: nextQty } : p);
        // Line existed (e.g. from manual add) but picked wasn't in sync - keep in sync.
        return [...current, {
          variantId: item.variantId,
          stockItemId: item.stockItemId,
          sku: item.sku,
          productTitle: item.productTitle,
          variantLabel: item.variantLabel,
          imageUrl: item.imageUrl,
          chips: [],
          unitPrice: existingLine.unitPrice,
          listPrice: existingLine.listPrice,
          quantity: nextQty,
        }];
      });
      setErrors((previous) => ({ ...previous, lines: '' }));
      if (!inStore && nextQty > availableUnits) {
        const shortBy = nextQty - Math.max(availableUnits, 0);
        return { ok: true as const, tone: 'warning' as const, message: `${item.sku} quantity increased to ${nextQty}. Short by ${shortBy} at this store — order will require pre-order handling.` };
      }
      return { ok: true as const, tone: 'success' as const, message: `${item.sku} quantity increased to ${nextQty}.` };
    }

    const newLine: OrderDraftLine = {
      key: item.variantId,
      stockItemId: item.stockItemId,
      sku: item.sku,
      title: item.productTitle,
      variantLabel: item.variantLabel,
      imageUrl: item.imageUrl,
      chips: [],
      available: availableUnits,
      listPrice: item.listPrice,
      quantity: '1',
      unitPrice: item.unitPrice,
      discountType: 'FIXED',
      discountValue: '',
    };
    setLines((current) => [...current, newLine]);
    setPicked((current) => [...current, {
      variantId: item.variantId,
      stockItemId: item.stockItemId,
      sku: item.sku,
      productTitle: item.productTitle,
      variantLabel: item.variantLabel,
      imageUrl: item.imageUrl,
      chips: [],
      unitPrice: item.unitPrice,
      listPrice: item.listPrice,
      quantity: 1,
    }]);
    setErrors((previous) => ({ ...previous, lines: '' }));

    if (!inStore && availableUnits <= 0) {
      return { ok: true as const, tone: 'warning' as const, message: `${item.sku} added. No stock available at this store — this line will be short.` };
    }
    return { ok: true as const, tone: 'success' as const, message: `${item.sku} added to order.` };
  };

  const channel = form.watch('channel');
  const inStore = channel === 'IN_STORE';
  const holdUntilValue = form.watch('holdUntil');

  // Spec 7.4 A: switching to In-store changes what is being promised, so the
  // consequences are spelled out and delivery fields stop applying.
  React.useEffect(() => {
    if (inStore) {
      form.setValue('deliveryCharge', '');
      form.setValue('holdUntil', '');
      setInitialStatus('PENDING');
      setInStoreConfirmed(false);
    }
  }, [inStore, form]);

  // Spec 7.4 F: online orders may exceed stock, but the consequence must be on
  // screen before saving, not discovered afterwards.
  const shortLines = inStore ? [] : lines.filter((line) => Number(line.quantity) > line.available);
  // Recheck against the server whenever the basket, a quantity, or the store
  // changes. Picker availability is only a snapshot; another order may reserve
  // stock while this form is open.
  const stockCheckKey = lines.map((line) => `${line.stockItemId}:${line.quantity}`).sort().join('|');
  React.useEffect(() => {
    if (!storeId || !stockCheckKey) return;
    let current = true;
    const stockItemIds = [...new Set(stockCheckKey.split('|').map((entry) => entry.split(':')[0]!).filter(Boolean))];
    void orderPickerAvailabilityAction({ stockItemIds, storeId }).then((result) => {
      if (current && result.ok) applyAvailability(result.data);
    });
    return () => {
      current = false;
    };
  }, [storeId, stockCheckKey, applyAvailability]);

  /** Drop the link but keep the typed details, so a mis-pick is cheap to undo. */
  const unlinkCustomer = () => {
    setSelectedCustomer(null);
    setCustomer((previous) => ({ ...previous, id: null, saveCustomer: true }));
  };

  const pickCustomer = (match: CustomerMatch) => {
    setSelectedCustomer(match);
    setCustomer({
      id: match.id,
      name: match.name,
      phone: match.primaryPhone ?? customer.phone,
      altPhone: match.altPhone ?? '',
      address: match.defaultAddress?.addressLine ?? '',
      // Canonical spelling so "Bogra"/"Bogura" both land on the district list,
      // and an upazila that does not belong to the district is dropped rather
      // than carried into a delivery that would be mis-sorted.
      district: canonicalDistrict(match.defaultAddress?.district),
      upazila: isUpazilaOf(match.defaultAddress?.district, match.defaultAddress?.upazila) ? (match.defaultAddress?.upazila ?? '') : '',
      note: '',
      saveCustomer: true,
    });
    // Picking a customer is a fresh start: clear the errors it just resolved.
    setErrors((current) => {
      const { customerName, customerPhone, deliveryAddress, deliveryDistrict, deliveryUpazila, ...rest } = current;
      void customerName;
      void customerPhone;
      void deliveryAddress;
      void deliveryDistrict;
      void deliveryUpazila;
      return rest;
    });
  };

  const validate = (): boolean => {
    const next: Record<string, string> = {};
    if (lines.length === 0) next.lines = 'Add at least one item.';
    for (const line of lines) {
      if (!Number.isInteger(Number(line.quantity)) || Number(line.quantity) <= 0)
        next.lines = 'Every line needs a whole quantity above zero.';
      if (!/^\d+(\.\d{1,2})?$/.test(line.unitPrice)) next.lines = 'Enter a valid unit price for every line.';
      if (line.discountValue && !/^\d+(\.\d{1,2})?$/.test(line.discountValue)) next.lines = 'Enter a valid discount amount.';
    }
    const holdUntilValue = form.getValues('holdUntil');
    if (holdUntilValue && inStore) next.holdUntil = 'A counter sale cannot have a Hold until date.';
    else if (holdUntilValue && holdUntilValue !== initial?.holdUntil && !isFutureBusinessDate(holdUntilValue)) {
      next.holdUntil = 'Choose a Hold until date strictly after today.';
    }
    /*
     * Counter sales do not need a customer on file. Everything that ships does:
     * the courier needs someone to call and somewhere to go.
     */
    if (!inStore) {
      if (customer.name.trim().length < 2) next.customerName = 'Enter the customer name';
      if (!/^01[3-9]\d{8}$/.test(customer.phone.replace(/[^\d]/g, '').replace(/^880/, '0'))) {
        next.customerPhone = 'Enter a valid mobile number (01XXXXXXXXX)';
      }
      if (customer.address.trim().length < 3) next.deliveryAddress = 'Enter the delivery address';
      if (customer.district.trim().length < 2) next.deliveryDistrict = 'Enter the district';
    } else if (customer.phone.trim() && !/^01[3-9]\d{8}$/.test(customer.phone.replace(/[^\d]/g, '').replace(/^880/, '0'))) {
      // A number that *is* given must still be usable — it is how the sale is
      // matched to a customer later.
      next.customerPhone = 'Enter a valid mobile number, or leave it blank';
    }
    setErrors(next);
    const firstError = Object.keys(next)[0];
    if (firstError) {
      /*
       * Say what is wrong, out loud. This used to toast only for a missing item
       * and silently scroll for everything else — so pressing Create with no
       * district did nothing visible and read as "the order won't save". The
       * messages are the field's own, so the toast and the inline error agree.
       */
      const anchor = firstError === 'lines' ? 'stage-items' : 'stage-customer';
      document.getElementById(anchor)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      const target = firstError === 'lines' ? null : firstError;
      if (target) scheduleFocus(target, 260);
      const summary = Object.values(next).filter(Boolean).join(' ');
      toast.error(summary || 'Check the highlighted fields.');
    }
    return Object.keys(next).length === 0;
  };

  const sendOrder = async (values: FormValues) => {
    const intent = intentRef.current;
    setServerError(null);
    if (initial && requiresEditReason && editReason.trim().length < 5) {
      const message = 'A reason of at least 5 characters is required for this restricted order edit.';
      setServerError(message);
      toast.error(message);
      return;
    }
    if (!validate()) return;
    if (totals.customerCollectable.lessThan(0)) {
      setServerError('Discounts cannot make the order total negative.');
      return;
    }
    if (values.amountPaid && dec(values.amountPaid).greaterThan(totals.customerCollectable)) {
      setServerError('Amount paid cannot exceed what the customer must pay.');
      return;
    }
    const shared = {
      customerName: customer.name.trim(),
      customerPhone: customer.phone.trim(),
      customerAltPhone: customer.altPhone.trim() || null,
      deliveryAddress: customer.address.trim(),
      deliveryDistrict: customer.district.trim(),
      deliveryUpazila: customer.upazila.trim() || null,
      deliveryNote: customer.note.trim() || null,
      holdUntil: values.holdUntil || null,
      internalNote: values.internalNote.trim() || null,
      courierNote: values.courierNote.trim() || null,
      lines: lines.map((line) => ({
        stockItemId: line.stockItemId,
        quantity: Number(line.quantity),
        unitPrice: line.unitPrice,
        discountType: line.discountValue ? line.discountType : null,
        discountValue: line.discountValue || null,
      })),
      deliveryCharge: values.deliveryCharge || null,
      orderDiscountType: values.orderDiscountValue ? values.orderDiscountType : null,
      orderDiscountValue: values.orderDiscountValue || null,
    };
    // Create only, and only once: an open order on this phone pauses the save.
    if (!initial && !exchange) {
      setCheckingPending(true);
      const phoneToCheck = customer.phone.trim();
      const pending = await pendingOrdersAction({
        phone: phoneToCheck,
        excludeOrderId: undefined,
      });
      setCheckingPending(false);
      const openOrders = pending.ok ? pending.data : [];
      setPendingOrders(openOrders);
      if (openOrders.length > 0 && !forceCreateRef.current) {
        setPendingDialogOpen(true);
        return;
      }
    }
    // Past validation/confirmation gates: consume the intent so a later retry uses the clicked action.
    intentRef.current = 'save';
    setSubmitIntent('save');

    setPending(true);
    // The three branches return different payloads (create, edit, exchange), so
    // the result is read structurally rather than through one action's type.
    let result: Awaited<ReturnType<typeof dispatch>>;
    try {
      result = await dispatch(values, shared);
    } catch (error) {
      /*
       * A server action can throw where no result is returned — a network drop, a
       * lost session, a body too large for the action transport. That used to
       * look like a button that did nothing: the spinner cleared and the form sat
       * there unchanged, so staff pressed it again and again. Whatever happens,
       * say what happened.
       */
      setPending(false);
      const message = error instanceof Error && error.message ? error.message : 'Something went wrong while saving.';
      setServerError(
        /unexpected response|failed to fetch|network/i.test(message)
          ? 'The connection dropped before the order was saved. Check the order list before trying again — it may have gone through.'
          : message,
      );
      toast.error('Could not save the order. See the message at the top of the form.');
      return;
    }
    setPending(false);
    if (result.ok) {
      if (initial) {
        toast.success(`Order ${initial.code} updated.`);
        router.push(`/orders/${initial.orderId}`);
        router.refresh();
        return;
      }

      // Create returns `id`; the exchange action returns `orderId` for the same thing.
      const payload = (result as { data: { id?: string; orderId?: string; code: string } }).data;
      const created = { id: payload.id ?? payload.orderId ?? '', code: payload.code };

      if (exchange) {
        // Spec 10.2: show the new order and the way back to the original.
        toast.success(`Exchange order ${created.code} created for ${exchange.originalOrderCode}.`, {
          action: {
            label: 'Open original',
            onClick: () => router.push(`/orders/${exchange.originalOrderId}`),
          },
        });
        router.push(`/orders/${created.id}`);
        router.refresh();
        return;
      }

      if (intent === 'save-print') {
        // Order is saved first; the print view loads the saved record and triggers printing.
        toast.success(`Order ${created.code} created.`);
        router.refresh();
        router.replace(`/print/orders/${created.id}/invoice?format=thermal&autoprint=1&returnTo=${encodeURIComponent(`/orders/${created.id}`)}`);
        return;
      }

      if (intent === 'another') {
        // Keep trading: channel, store and date survive; the customer, basket
        // and notes do not. The toast proves the save happened before the
        // form clears, so an empty form is never mistaken for a failed save.
        toast.success(`Order ${created.code} created — ready for the next one.`);
        resetForAnother();
        return;
      }

      toast.success(`Order ${created.code} created.`);
      router.push(`/orders/${created.id}`);
      router.refresh();
      return;
    }
    // A rejected save is never silent: the banner names it and the toast repeats
    // it, so a scrolled-down form still reports the failure.
    setServerError(result.error);
    toast.error(result.error);
    if (result.fieldErrors) {
      const mapped: Record<string, string> = {};
      for (const [field, messages] of Object.entries(result.fieldErrors)) mapped[field] = messages[0] ?? '';
      setErrors(mapped);
      // Send the eye to the first field the server objected to.
      const first = Object.keys(mapped)[0];
      if (first) {
        scheduleFocus(first, 60);
      }
    }
  };

  /** The one call that actually persists. Kept separate so its errors are catchable. */
  const dispatch = async (values: FormValues, shared: Record<string, unknown>) =>
    initial
      ? updateOrderAction({
          ...shared,
          reason: requiresEditReason ? editReason.trim() : null,
          orderId: initial.orderId,
          expectedVersion: initial.expectedVersion,
          idempotencyKey: `${idempotencyKey}-edit-${initial.expectedVersion}`,
        })
      : exchange
        ? createExchangeOrderAction({
            ...shared,
            originalOrderId: exchange.originalOrderId,
            selections: exchange.selections,
            storeId: values.storeId,
            channel: values.channel,
            orderDate: values.orderDate,
            customerId: customer.id,
            saveCustomer: customer.id ? false : customer.saveCustomer,
            amountPaid: values.amountPaid || null,
            idempotencyKey,
          })
        : createOrderAction({
            ...shared,
            storeId: values.storeId,
            channel: values.channel,
            orderDate: values.orderDate,
            customerId: customer.id,
            saveCustomer: customer.id ? false : customer.saveCustomer,
            amountPaid: values.amountPaid || null,
            // Ignored by the service for a counter sale, which cannot be held.
            initialStatus: inStore
              ? undefined
              : holdUntilValue && initialStatus !== 'PRE_ORDER'
                ? 'ON_HOLD'
                : initialStatus,
            idempotencyKey,
          });

  /**
   * "Save & Create Another" (spec 7.4) keeps the trading context — the same
   * channel and store — and clears everything specific to the finished sale.
   */
  const resetForAnother = () => {
    const keepStore = form.getValues('storeId');
    const keepChannel = form.getValues('channel');
    const keepOrderDate = form.getValues('orderDate');
    form.reset({
      storeId: keepStore,
      channel: keepChannel,
      orderDate: keepOrderDate,
      holdUntil: '',
      internalNote: '',
      courierNote: '',
      deliveryCharge: '',
      orderDiscountType: 'FIXED',
      orderDiscountValue: '',
      amountPaid: '',
    });
    setLines([]);
    setSelectedCustomer(null);
    setCustomer({
      id: null,
      name: '',
      phone: '',
      altPhone: '',
      address: '',
      district: '',
      upazila: '',
      note: '',
      saveCustomer: true,
    });
    setServerError(null);
    setErrors({});
    setInStoreConfirmed(false);
    // The next sale starts from the default rather than inheriting this choice.
    setInitialStatus('PENDING');
    chooseIntent('save');
    setPending(false);
    forceCreateRef.current = false;
    setPendingOrders(null);
    setPendingDialogOpen(false);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const submitOrder = form.handleSubmit(sendOrder);

  const onSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    /*
     * Always take the submit away from the browser.
     *
     * This handler is the only thing that prevents a native submission, and there
     * are three ways through it: the in-store confirmation gate, the save, and
     * the early returns inside it. Only the gate used to call preventDefault, so
     * on the normal path the browser ALSO performed its own submit of the same
     * form — a GET to /orders/new, because the form has no action. That reload
     * discarded the whole form, aborted the in-flight server action and landed
     * the user back on an empty Create order page: the reported "it just clears
     * the field and does nothing". Nothing was ever saved.
     *
     * Cancelling once, up front, makes the JS path the only path. It has to
     * happen before any branch, not inside one.
     */
    event.preventDefault();
    // An in-store order posts its Available → Complete movement at save time, so it
    // gets a confirmation step listing exactly what is being sold (spec 7.4 F).
    if (inStore && !isEdit && !inStoreConfirmed) {
      if (validate()) setShowInStoreDialog(true);
      return;
    }
    void submitOrder();
  };

  const hasLineError = Boolean(errors.lines) || lines.length === 0;
  const hasCustomerError = Boolean(errors.customerName || errors.customerPhone || errors.deliveryAddress || errors.deliveryDistrict);
  const amountPaidValue = form.watch('amountPaid');
  const advance = amountPaidValue ? dec(amountPaidValue || '0') : dec(0);
  const hasPaymentError =
    totals.customerCollectable.lessThan(0) ||
    Boolean(amountPaidValue && dec(amountPaidValue || '0').greaterThan(totals.customerCollectable));
  const stages: FormStage[] = [
    {
      id: 'stage-setup',
      label: 'Setup',
      hint: 'Channel & store',
      done: Boolean(storeId),
    },
    {
      id: 'stage-customer',
      label: 'Customer',
      hint: 'Who receives it',
      done: Boolean(customer.name && customer.phone),
      error: hasCustomerError,
    },
    {
      id: 'stage-items',
      label: 'Items',
      hint: `${lines.length} line${lines.length === 1 ? '' : 's'}`,
      done: lines.length > 0,
      error: hasLineError,
    },
    {
      id: 'stage-payment',
      label: 'Payment',
      hint: formatMoney(totals.customerCollectable),
      done: !hasPaymentError,
      error: hasPaymentError,
    },
  ];
  // In-store sales only need a store and something to sell.
  const missing = [
    !storeId && 'store',
    lines.length === 0 && 'at least one item',
    !inStore && !customer.name && 'customer name',
    !inStore && !customer.phone && 'mobile number',
    !inStore && !customer.address && 'delivery address',
    !inStore && !customer.district && 'district',
  ].filter(Boolean) as string[];

  return {
    router,
    isEdit,
    editReason,
    setEditReason,
    lines,
    setLines,
    exchangeDefaults,
    picked,
    setPicked,
    available,
    setAvailable,
    applyAvailability,
    pickerOpen,
    setPickerOpen,
    scanOpen,
    setScanOpen,
    inStoreConfirmed,
    setInStoreConfirmed,
    showInStoreDialog,
    setShowInStoreDialog,
    pendingOrders,
    setPendingOrders,
    checkingPending,
    setCheckingPending,
    pendingDialogOpen,
    setPendingDialogOpen,
    customer,
    setCustomer,
    selectedCustomer,
    setSelectedCustomer,
    errors,
    setErrors,
    serverError,
    setServerError,
    pending,
    setPending,
    focusTimers,
    scheduleFocus,
    submitIntent,
    setSubmitIntent,
    intentRef,
    chooseIntent,
    initialStatus,
    setInitialStatus,
    forceCreateRef,
    idempotencyKey,
    form,
    storeId,
    totals,
    applyPicked,
    applyLines,
    handleScanAdd,
    channel,
    inStore,
    holdUntilValue,
    shortLines,
    stockCheckKey,
    unlinkCustomer,
    pickCustomer,
    validate,
    sendOrder,
    dispatch,
    resetForAnother,
    submitOrder,
    onSubmit,
    hasLineError,
    hasCustomerError,
    amountPaidValue,
    advance,
    hasPaymentError,
    stages,
    missing,
    stores,
    initial,
    exchange,
    categories,
    brands,
    canPrintInvoice,
    requiresEditReason,
  };
}
