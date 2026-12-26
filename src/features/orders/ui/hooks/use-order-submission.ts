'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import type { UseFormReturn } from 'react-hook-form';
import { toast } from 'sonner';
import { focusField } from '@/lib/forms/focus';
import { createOrderAction, updateOrderAction } from '@/features/orders/server/actions';
import { pendingOrdersAction } from '@/features/customers/server/actions';
import type { PendingOrderMatch } from '@/features/customers/server';
import { createExchangeOrderAction } from '@/features/returns/server/actions';
import { dec } from '@/lib/money';
import { isFutureBusinessDate } from '@/features/orders/domain/hold-until';
import type { priceOrder } from '@/features/orders/domain/pricing';
import { generateIdempotencyKey } from '@/lib/utils';
import type { CustomerDraft } from './use-order-customer';
import type { OrderDraftLine } from '@/features/orders/ui/components//order-line-table';
import type { FormValues, OrderFormInitial, ExchangeContext } from '@/features/orders/ui/forms/order-form-schema';
import { userFacingError } from '@/lib/user-facing-error';
import { actionErrorMessage } from '@/lib/forms/action-error';

type Totals = ReturnType<typeof priceOrder>;

/**
 * The fields this form renders an input for. A server rejection naming anything
 * else is reported in the banner instead of being attached to a control that
 * does not exist.
 */
const FIELD_IDS_ON_FORM = [
  'storeId',
  'channel',
  'orderDate',
  'holdUntil',
  'initialStatus',
  'customerName',
  'customerPhone',
  'customerAltPhone',
  'deliveryAddress',
  'deliveryDistrict',
  'deliveryUpazila',
  'deliveryCharge',
  'orderDiscountValue',
  'internalNote',
  'courierNote',
  'amountPaid',
  'lines',
  'reason',
];

type SubmissionDeps = {
  form: UseFormReturn<FormValues>;
  totals: Totals;
  lines: OrderDraftLine[];
  resetLines: () => void;
  customer: CustomerDraft;
  resetCustomer: () => void;
  setPendingOrders: React.Dispatch<React.SetStateAction<PendingOrderMatch[] | null>>;
  setPendingDialogOpen: React.Dispatch<React.SetStateAction<boolean>>;
  setCheckingPending: React.Dispatch<React.SetStateAction<boolean>>;
  setErrors: React.Dispatch<React.SetStateAction<Record<string, string>>>;
  inStore: boolean;
  isEdit: boolean;
  inStoreConfirmed: boolean;
  setInStoreConfirmed: React.Dispatch<React.SetStateAction<boolean>>;
  setShowInStoreDialog: React.Dispatch<React.SetStateAction<boolean>>;
  holdUntilValue: string;
  /** Short across every store the user may draw from — visible figures loaded. */
  combinedShort: boolean;
  /** Short at the selected store, but covered by the combined visible scope. */
  transferResolvable: boolean;
  initial?: OrderFormInitial;
  exchange?: ExchangeContext | null;
  requiresEditReason: boolean;
  /** True only when the operator deliberately replaced the store's amount. */
  deliveryChargeOverride: boolean;
  /**
   * Called ONLY after a new order (or exchange) was successfully created,
   * with the quantities that actually made it into that order — the hook the
   * staff cart uses to consume exactly what was sold. Never called for edits,
   * failed submissions, imports or navigation.
   */
  onOrderCreated?: (ordered: Array<{ stockItemId: string; quantity: number }>) => void;
  /**
   * Called once a brand-new order has been saved (every intent: save,
   * save & print, save & create another) so the browser-side creation draft
   * can be cleared. Never called for edits, exchanges or failed submissions:
   * a failed save keeps the draft exactly as it was.
   */
  onDraftConsumed?: () => void;
};

/**
 * Submission and mutation coordination for the order form: field validation,
 * the duplicate-open-order gate, the single persistence dispatch (create, edit
 * or exchange), navigation after a save, and the "save & create another" reset.
 */
export function useOrderSubmission({
  form,
  totals,
  lines,
  onOrderCreated,
  resetLines,
  customer,
  resetCustomer,
  setPendingOrders,
  setPendingDialogOpen,
  setCheckingPending,
  setErrors,
  inStore,
  isEdit,
  inStoreConfirmed,
  setInStoreConfirmed,
  setShowInStoreDialog,
  holdUntilValue,
  combinedShort,
  transferResolvable,
  initial,
  exchange,
  requiresEditReason,
  deliveryChargeOverride,
  onDraftConsumed,
}: SubmissionDeps) {
  const router = useRouter();
  const [editReason, setEditReason] = React.useState('');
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
  /**
   * What the order will actually open as (spec 9.2/9.3).
   *
   * An explicit choice always wins. Otherwise availability decides, but only
   * from figures that have really arrived: an unanswered visible-scope call
   * leaves the default alone and lets the server — which recalculates both
   * scopes inside the transaction — make the call.
   */
  const effectiveInitialStatus: 'PENDING' | 'PRE_ORDER' | 'ON_HOLD' = React.useMemo(() => {
    if (initialStatus === 'ON_HOLD' || initialStatus === 'PRE_ORDER') return initialStatus;
    if (combinedShort) return 'PRE_ORDER';
    if (transferResolvable) return 'ON_HOLD';
    return holdUntilValue ? 'ON_HOLD' : 'PENDING';
  }, [initialStatus, combinedShort, transferResolvable, holdUntilValue]);
  /** Set only after staff have seen the open-order warning and chosen to proceed. */
  const forceCreateRef = React.useRef(false);
  const [idempotencyKey, setIdempotencyKey] = React.useState(() => generateIdempotencyKey());

  const validate = (): boolean => {
    const next: Record<string, string> = {};
    if (lines.length === 0) next.lines = 'Add at least one item.';
    for (const line of lines) {
      if (!Number.isInteger(Number(line.quantity)) || Number(line.quantity) <= 0)
        next.lines = 'Every line needs a whole quantity above zero.';
      if (!/^\d+(\.\d{1,2})?$/.test(line.unitPrice)) next.lines = 'Enter a valid unit price for every line.';
      if (line.discountValue && !/^\d+(\.\d{1,2})?$/.test(line.discountValue)) next.lines = 'Enter a valid discount amount.';
    }
    const holdUntil = form.getValues('holdUntil');
    if (holdUntil && inStore) next.holdUntil = 'A counter sale cannot have a Hold until date.';
    else if (holdUntil && holdUntil !== initial?.holdUntil && !isFutureBusinessDate(holdUntil)) {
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
            initialStatus: inStore ? undefined : effectiveInitialStatus,
            idempotencyKey,
          });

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
      /*
       * Delivery note is hidden on this form but still part of the order
       * contract. While editing, a blank draft therefore means "untouched",
       * never "erase it" — the note the order already carries is sent back
       * unchanged so saving an unrelated field cannot wipe it.
       */
      deliveryNote: customer.note.trim() || initial?.customer.note?.trim() || null,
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
      deliveryChargeOverride,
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
      const message = userFacingError(error, 'The order was not saved. Please try again.');
      setServerError(
        /unexpected response|failed to fetch|network|connection/i.test(message)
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

      // The order now exists: consume exactly the quantities it included from
      // the staff cart, preserving unused quantities and items added since the
      // import. A failed submission never reaches this branch.
      onOrderCreated?.(shared.lines.map((line) => ({ stockItemId: line.stockItemId, quantity: line.quantity })));

      // The saved order supersedes the browser draft: clear it for every
      // create intent (save / save & print / save & create another). Edits
      // and exchanges never record a draft, so this is a no-op there.
      if (!exchange) onDraftConsumed?.();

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
        // No refresh of the create page here: the replace below leaves it
        // immediately, so refreshing it was a wasted RSC request.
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
    /*
     * A rejected save is never silent: the banner names it and the toast repeats
     * it, so a scrolled-down form still reports the failure.
     *
     * When the server rejected a field this form does not render — an in-store
     * order has no delivery address or district, and those inputs are hidden —
     * "Please fix the highlighted fields" points at nothing. `actionErrorMessage`
     * names the rejected field instead, and only the fields that ARE on screen
     * get an inline message and receive focus.
     */
    const inlineErrors: Record<string, string> = {};
    if (result.fieldErrors) {
      for (const [field, messages] of Object.entries(result.fieldErrors)) {
        if (!FIELD_IDS_ON_FORM.includes(field)) continue;
        inlineErrors[field] = messages[0] ?? '';
      }
    }
    const message = actionErrorMessage(result, FIELD_IDS_ON_FORM);
    setServerError(message);
    toast.error(message);
    if (Object.keys(inlineErrors).length > 0) {
      setErrors(inlineErrors);
      // Send the eye to the first field the server objected to that is visible.
      const first = Object.keys(inlineErrors)[0];
      if (first) {
        scheduleFocus(first, 60);
      }
    }
  };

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
    resetLines();
    resetCustomer();
    setServerError(null);
    setErrors({});
    setInStoreConfirmed(false);
    /*
     * Rotate the idempotency key: the previous key now belongs to the order
     * just created, and resubmitting it makes the server reject the next sale
     * as a duplicate ("already submitted") — Save & another broke on the
     * second order unless the page was refreshed.
     */
    setIdempotencyKey(generateIdempotencyKey());
    // The next sale starts from the default rather than inheriting this choice.
    setInitialStatus('PENDING');
    chooseIntent('save');
    setPending(false);
    forceCreateRef.current = false;
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const submitOrder = form.handleSubmit(sendOrder);

  const onSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    /*
     * Always take the submit away from the browser.
     *
     * This handler is the only thing that prevents a native submission, and there
     * are three ways through it: the in-store confirmation gate, the save, and the
     * early returns inside it. Only the gate used to call preventDefault, so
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

  return {
    router,
    editReason,
    setEditReason,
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
    effectiveInitialStatus,
    forceCreateRef,
    idempotencyKey,
    validate,
    sendOrder,
    dispatch,
    resetForAnother,
    submitOrder,
    onSubmit,
  };
}
