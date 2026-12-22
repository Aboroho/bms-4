'use client';

import * as React from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import type { FormStage } from '@/components/shared/form-stages';
import { formatMoney, dec } from '@/lib/money';
import { toDateInputValue } from '@/lib/dates';
import { priceOrder } from '@/features/orders/domain/pricing';
import { calculateStoreDeliveryCharge } from '@/features/store-delivery/shared';
import { useOrderCustomer } from './use-order-customer';
import { useOrderLineSelection } from './use-order-line-selection';
import { useOrderSubmission } from './use-order-submission';
import {
  formSchema,
  type FormValues,
  type OrderFormProps,
} from '@/features/orders/ui/forms/order-form-schema';

/**
 * The order form's parent hook.
 *
 * It owns react-hook-form (the field-level money and date values), the derived
 * read-model values the UI stages from, and coordinates three focused hooks:
 * line selection/availability, customer matching, and submission/mutation.
 * Every value the OrderForm component consumes is re-exported unchanged.
 */
export function useOrderForm({
  stores,
  activeStoreId,
  initial,
  exchange,
  categories = [],
  brands = [],
  canPrintInvoice = false,
  requiresEditReason = false,
  deliveryRateCards = [],
  canOverrideDeliveryCharge = false,
}: OrderFormProps) {
  const isEdit = Boolean(initial);
  // Spec 10.2: the exchange form starts empty — the new items are chosen here.
  const exchangeDefaults = exchange
    ? {
        storeId: exchange.storeId,
        channel: exchange.channel,
      }
    : null;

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
  const channel = form.watch('channel');
  const inStore = channel === 'IN_STORE';
  const holdUntilValue = form.watch('holdUntil');

  const [pickerOpen, setPickerOpen] = React.useState(false);
  const [scanOpen, setScanOpen] = React.useState(false);
  const [inStoreConfirmed, setInStoreConfirmed] = React.useState(false);
  const [showInStoreDialog, setShowInStoreDialog] = React.useState(false);
  // Field-level errors are shared: the customer, line and submission hooks all
  // read and clear slices of the same map, so the state lives here.
  const [errors, setErrors] = React.useState<Record<string, string>>({});
  /*
   * The delivery charge is calculated from the store's own rules for the
   * selected district. The field stays read-only until a permitted operator
   * explicitly takes it over; changing the store or district always restores
   * the calculated amount.
   */
  const [deliveryOverride, setDeliveryOverride] = React.useState(false);

  const {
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
    unlinkCustomer,
    pickCustomer,
    resetCustomer,
  } = useOrderCustomer({ initial, exchange, setErrors });

  const deliveryRateCard = React.useMemo(
    () => deliveryRateCards.find((card) => card.storeId === storeId) ?? null,
    [deliveryRateCards, storeId],
  );
  const calculatedDeliveryCharge = React.useMemo(() => {
    if (!deliveryRateCard) return '';
    try {
      return calculateStoreDeliveryCharge(deliveryRateCard, customer.district).deliveryCharge;
    } catch {
      // A store with no usable configuration leaves the field empty; saving
      // reports the configuration problem from the server.
      return '';
    }
  }, [deliveryRateCard, customer.district]);

  const {
    lines,
    setLines,
    picked,
    setPicked,
    available,
    setAvailable,
    visibleScope,
    applyAvailability,
    applyScopes,
    applyPicked,
    applyLines,
    handleScanAdd,
    shortLines,
    shortVisibleLines,
    combinedShort,
    transferResolvable,
    visibleLoaded,
    stockCheckKey,
    resetLines,
  } = useOrderLineSelection({ initialLines: initial?.lines ?? [], inStore, storeId, setErrors });

  const deliveryLocationKey = `${channel}|${storeId}|${customer.district}`;
  const lastDeliveryLocationKey = React.useRef(deliveryLocationKey);

  /*
   * First paint: a new order starts at the store's calculated amount. An edit
   * keeps the amount it was saved with, and shows it as an override when the
   * store's current rules would price it differently.
   */
  React.useEffect(() => {
    if (inStore) return;
    if (initial) {
      setDeliveryOverride(Boolean(initial.deliveryCharge) && initial.deliveryCharge !== calculatedDeliveryCharge);
      return;
    }
    form.setValue('deliveryCharge', calculatedDeliveryCharge);
    // Runs once per mounted form, not on every rate-card refresh.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // A new store or district means the old amount no longer applies: drop any
  // override and show the freshly calculated charge.
  React.useEffect(() => {
    if (lastDeliveryLocationKey.current === deliveryLocationKey) return;
    lastDeliveryLocationKey.current = deliveryLocationKey;
    if (inStore) return;
    form.setValue('deliveryCharge', calculatedDeliveryCharge);
    setDeliveryOverride(false);
  }, [deliveryLocationKey, calculatedDeliveryCharge, form, inStore]);

  const restoreCalculatedDelivery = React.useCallback(() => {
    form.setValue('deliveryCharge', calculatedDeliveryCharge);
    setDeliveryOverride(false);
  }, [form, calculatedDeliveryCharge]);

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

  const {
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
  } = useOrderSubmission({
    form,
    totals,
    lines,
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
    deliveryChargeOverride: deliveryOverride,
  });

  // Spec 7.4 A: switching to In-store changes what is being promised, so the
  // consequences are spelled out and delivery fields stop applying.
  React.useEffect(() => {
    if (inStore) {
      form.setValue('deliveryCharge', '');
      form.setValue('holdUntil', '');
      setInitialStatus('PENDING');
      setInStoreConfirmed(false);
    }
  }, [inStore, form, setInitialStatus, setInStoreConfirmed]);

  /*
   * An empty item list is not an error on a form nobody has submitted yet — it
   * is simply the next thing to do. Marking it red from the first paint made a
   * fresh order look broken.
   */
  const hasLineError = Boolean(errors.lines);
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
      done: lines.length > 0 && !hasPaymentError,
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
    visibleScope,
    applyAvailability,
    applyScopes,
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
    effectiveInitialStatus,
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
    shortVisibleLines,
    combinedShort,
    transferResolvable,
    visibleLoaded,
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
    deliveryRateCard,
    calculatedDeliveryCharge,
    deliveryOverride,
    setDeliveryOverride,
    restoreCalculatedDelivery,
    canOverrideDeliveryCharge,
  };
}
