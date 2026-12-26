'use client';

import * as React from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { toast } from 'sonner';
import type { FormStage } from '@/components/shared/form-stages';
import { useCart } from '@/features/cart/ui/cart-provider';
import {
  hydrateOrderCartItemsAction,
  orderCatalogueFilterOptionsAction,
  orderPickerStockScopesAction,
} from '@/features/orders/server/picker.actions';
import type { CustomerMatch } from '@/features/customers/server';
import type { OrderDraftLine } from '@/features/orders/ui/components/order-line-table';
import type { PickedOrderLine } from '@/features/orders/ui/components/order-product-picker';
import { useLocalDraft } from '@/lib/use-local-draft';
import type { CartImportIssue } from '@/features/orders/ui/forms/cart-import';
import { formatMoney, dec } from '@/lib/money';
import { toDateInputValue } from '@/lib/dates';
import { priceOrder } from '@/features/orders/domain/pricing';
import { calculateStoreDeliveryCharge } from '@/features/store-delivery/shared';
import type { CustomerDraft } from './use-order-customer';
import { useOrderCustomer } from './use-order-customer';

/**
 * The one browser-side creation draft for a brand-new order. Everything the
 * operator typed to get the order ready: form values, the customer draft and
 * any picked customer, the basket (both views), the delivery-charge override
 * and the creation settings. Transient UI (dialogs, loading, validation
 * errors) and stock figures are deliberately absent — availability is
 * re-fetched from the server after a restore, never trusted from storage.
 */
type OrderFormDraft = {
  values: FormValues;
  customer: CustomerDraft;
  selectedCustomer: CustomerMatch | null;
  lines: OrderDraftLine[];
  picked: PickedOrderLine[];
  deliveryOverride: boolean;
  initialStatus: 'PENDING' | 'PRE_ORDER' | 'ON_HOLD';
};
import { useOrderLineSelection } from './use-order-line-selection';
import { useOrderSubmission } from './use-order-submission';
import {
  CHANNELS,
  formSchema,
  type FormValues,
  type OrderFormProps,
} from '@/features/orders/ui/forms/order-form-schema';
import { preferredOrderChannel } from '@/features/orders/domain/channels';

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
  categories: categoriesProp,
  brands: brandsProp,
  canPrintInvoice = false,
  requiresEditReason = false,
  deliveryRateCards = [],
  canOverrideDeliveryCharge = false,
  authorizedChannelsByStore,
  customerPrefill,
  importCartOnMount = false,
  cartImportNonce = null,
}: OrderFormProps) {
  const isEdit = Boolean(initial);
  // Spec 10.2: the exchange form starts empty — the new items are chosen here.
  const exchangeDefaults = exchange
    ? {
        storeId: exchange.storeId,
        channel: exchange.channel,
      }
    : null;

  /*
   * Creation starts on a channel the user is actually authorised for at the
   * initially selected store: Facebook when available (the historical
   * default), otherwise the first authorised channel — a single authorised
   * channel is therefore selected automatically. Without server-supplied
   * channel capabilities (edit mode, tests) the legacy default stands.
   */
  const initialStoreId = exchangeDefaults?.storeId ?? (activeStoreId || stores[0]?.id || '');
  const creationDefaultChannel =
    initial?.channel ??
    exchangeDefaults?.channel ??
    (authorizedChannelsByStore
      ? preferredOrderChannel(authorizedChannelsByStore[initialStoreId] ?? []) ?? 'FACEBOOK'
      : 'FACEBOOK');

  const form = useForm<FormValues>({
    resolver: zodResolver(formSchema),
    defaultValues: {
      storeId: initialStoreId,
      channel: creationDefaultChannel,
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

  /*
   * Which channels the Channel select may offer. Creation is limited to the
   * channels the server authorised for the selected store (the server
   * re-checks at submit time, so this filtering is honesty, not security).
   * Edit and exchange keep their legacy lists: an existing order's channel is
   * fixed by its origin, and an exchange replacement inherits the original
   * order's channel — Website is only shown when the order being edited or
   * exchanged already is one, exactly as before.
   */
  const authorizedChannels = authorizedChannelsByStore ? (authorizedChannelsByStore[storeId] ?? []) : undefined;
  const channelOptions = (() => {
    if (isEdit) return CHANNELS.filter((option) => option.value !== 'WEBSITE' || initial?.channel === 'WEBSITE');
    if (exchange) return CHANNELS.filter((option) => option.value !== 'WEBSITE' || exchange.channel === 'WEBSITE');
    if (authorizedChannels) return CHANNELS.filter((option) => authorizedChannels.includes(option.value));
    return CHANNELS.filter((option) => option.value !== 'WEBSITE');
  })();
  /** Creation at a store whose role grants no channel capability at all. */
  const channelUnavailable = !isEdit && !exchange && authorizedChannels !== undefined && authorizedChannels.length === 0;

  /*
   * Keep the selected channel inside the authorised set when the store (or a
   * restored draft) changes it: an unauthorised value would only be refused by
   * the server, so the form moves it to the preferred authorised channel
   * immediately. A single authorised channel is thus auto-selected, and with
   * several the first (Facebook-preferred) wins.
   */
  React.useEffect(() => {
    if (isEdit || exchange || !authorizedChannelsByStore) return;
    const list = authorizedChannelsByStore[storeId] ?? [];
    if (list.length === 0) return;
    if (!list.includes(form.getValues('channel'))) {
      form.setValue('channel', preferredOrderChannel(list) ?? list[0]!);
    }
  }, [isEdit, exchange, authorizedChannelsByStore, storeId, form]);

  const [pickerOpen, setPickerOpenState] = React.useState(false);
  /*
   * The picker's category/brand filter lists are needed only once the picker
   * opens, so the create/edit pages no longer load them on every render
   * (mirrors the order-detail line editor). Callers may still pass lists
   * through explicitly; `undefined` means "load lazily on first open".
   * A failed load leaves the picker with empty filter lists and is retried
   * on the next open — it never blocks adding items.
   */
  const [filterOptions, setFilterOptions] = React.useState<{
    categories: Array<{ id: string; name: string }>;
    brands: Array<{ id: string; name: string }>;
  } | null>(null);
  const filterLoadAttemptedRef = React.useRef(false);
  const categories = categoriesProp ?? filterOptions?.categories ?? [];
  const brands = brandsProp ?? filterOptions?.brands ?? [];
  const setPickerOpen = React.useCallback(
    (open: boolean) => {
      if (
        open &&
        categoriesProp === undefined &&
        brandsProp === undefined &&
        !filterOptions &&
        !filterLoadAttemptedRef.current
      ) {
        filterLoadAttemptedRef.current = true;
        void (async () => {
          try {
            const result = await orderCatalogueFilterOptionsAction();
            if (result.ok) setFilterOptions(result.data);
            else filterLoadAttemptedRef.current = false;
          } catch {
            filterLoadAttemptedRef.current = false;
          }
        })();
      }
      setPickerOpenState(open);
    },
    [categoriesProp, brandsProp, filterOptions],
  );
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

  /*
   * Refs bridging the creation draft (wired below, before the delivery-charge
   * effects) and the submission hook (which owns `initialStatus` and reports
   * a saved order). The draft restores earlier than the submission hook runs,
   * so it reaches that state through these mirrors, assigned after the
   * submission hook below executes.
   */
  const draftClearRef = React.useRef<(() => void) | null>(null);
  const initialStatusRef = React.useRef<'PENDING' | 'PRE_ORDER' | 'ON_HOLD'>('PENDING');
  const setInitialStatusRef = React.useRef<((value: 'PENDING' | 'PRE_ORDER' | 'ON_HOLD') => void) | null>(null);
  /** Set by the draft restore when it actually applies a saved draft. */
  const draftRestoredRef = React.useRef(false);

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
  } = useOrderCustomer({ initial, exchange, customerPrefill, setErrors });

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
    importCartLines,
    detailByProduct,
    selectionForLine,
    changeLineVariant,
    shortLines,
    shortVisibleLines,
    combinedShort,
    transferResolvable,
    visibleLoaded,
    stockCheckKey,
    resetLines,
  } = useOrderLineSelection({ initialLines: initial?.lines ?? [], inStore, storeId, setErrors });

  /*
   * Staff-cart integration. The cart itself is frontend-only (user-scoped
   * localStorage, see features/cart); here it only ever FEEDS this form's
   * existing line/picker state. Nothing is consumed at import time — cart
   * quantities are subtracted only after an order is actually created (the
   * onOrderCreated callback below), so a cancelled checkout, a failed
   * submission or plain navigation leaves the cart untouched.
   */
  const cart = useCart();
  const [cartImportIssues, setCartImportIssues] = React.useState<CartImportIssue[]>([]);
  const [importingCart, setImportingCart] = React.useState(false);
  const importInFlightRef = React.useRef(false);

  const importCartItems = React.useCallback(async () => {
    if (importInFlightRef.current || isEdit) return;
    const items = cart.items;
    if (!cart.enabled || items.length === 0) {
      setCartImportIssues([]);
      return;
    }
    importInFlightRef.current = true;
    setImportingCart(true);
    try {
      const requests = items.map((item) => ({ stockItemId: item.stockItemId, quantity: item.quantity }));
      const snapshots = Object.fromEntries(
        items.map((item) => [item.stockItemId, { sku: item.snapshot.sku, productTitle: item.snapshot.productTitle }]),
      );
      // ONE batched, read-only request for the whole cart — current prices,
      // titles, images and availability all come from the server here; the
      // stored snapshots are display-only and never trusted.
      const result = await hydrateOrderCartItemsAction({ stockItemIds: requests.map((request) => request.stockItemId), storeId });
      if (!result.ok) {
        toast.error(result.error);
        return;
      }
      const merged = importCartLines({
        hydrated: result.data.items,
        requests,
        availability: result.data.availability,
        inStore,
        snapshots,
      });
      setCartImportIssues(merged.issues);
      if (merged.addedUnits > 0) {
        toast.success(`${merged.addedUnits} unit${merged.addedUnits === 1 ? '' : 's'} from the cart added to the order.`);
      }
      if (merged.issues.length > 0) {
        toast.warning(`${merged.issues.length} cart item${merged.issues.length === 1 ? '' : 's'} need attention — see the Items card.`);
      }
    } finally {
      importInFlightRef.current = false;
      setImportingCart(false);
    }
  }, [isEdit, cart, storeId, inStore, importCartLines]);

  /** Drops an unavailable cart item from the cart and from the issue list. */
  const removeCartIssue = React.useCallback(
    (stockItemId: string) => {
      cart.removeItem(stockItemId);
      setCartImportIssues((current) => current.filter((issue) => issue.stockItemId !== stockItemId));
    },
    [cart],
  );

  /*
   * Arriving through the cart checkout (?fromCart=1) imports the cart once per
   * checkout, after the cart has hydrated from localStorage. The drawer sends
   * a fresh cartImport nonce on every checkout, so checking out from the
   * drawer while already standing on this page (same-path navigation, form
   * already mounted) imports again instead of being swallowed by a
   * once-per-mount flag; a plain mount with importCartOnMount uses the
   * 'initial' nonce. The ref keeps re-renders and StrictMode's double effect
   * from importing the same checkout twice.
   */
  const importedNonceRef = React.useRef<string | null>(null);
  React.useEffect(() => {
    if (isEdit || !importCartOnMount) return;
    const nonce = cartImportNonce ?? 'initial';
    if (importedNonceRef.current === nonce) return;
    if (!cart.hydrated) return;
    importedNonceRef.current = nonce;
    if (cart.count > 0) void importCartItems();
  }, [importCartOnMount, cartImportNonce, isEdit, cart.hydrated, cart.count, importCartItems]);

  const deliveryLocationKey = `${channel}|${storeId}|${customer.district}`;
  const lastDeliveryLocationKey = React.useRef(deliveryLocationKey);

  /*
   * The browser-side creation draft (creation only — edits and exchanges have
   * their own server truth and never read or write it). `useLocalDraft`
   * restores before it persists, so the initial empty form can never
   * overwrite a saved draft; persistence additionally requires a *meaningful*
   * change (anything beyond the pristine first-render state), which also
   * keeps a just-discarded form from resurrecting a draft. Stock figures are
   * stripped before saving and re-fetched from the server after a restore.
   */
  const draftEnabled = !isEdit && !exchange;
  const watchedFormValues = form.watch();
  const buildDraft = (): OrderFormDraft => ({
    values: watchedFormValues,
    customer,
    selectedCustomer,
    lines: lines.map((line) => ({ ...line, available: undefined })),
    picked,
    deliveryOverride,
    initialStatus: initialStatusRef.current,
  });
  const pristineDraftRef = React.useRef<{ json: string; draft: OrderFormDraft } | null>(null);
  if (pristineDraftRef.current === null) {
    const pristine = buildDraft();
    pristineDraftRef.current = { json: JSON.stringify(pristine), draft: pristine };
  }

  const restoreDraft = (draft: OrderFormDraft | null) => {
    if (!draft?.values || !Array.isArray(draft.lines) || !Array.isArray(draft.picked)) return;
    const restoredStoreId = stores.some((store) => store.id === draft.values.storeId)
      ? draft.values.storeId
      : activeStoreId || stores[0]?.id || draft.values.storeId;
    const values = { ...draft.values, storeId: restoredStoreId };
    form.reset(values);
    if (draft.customer) setCustomer(draft.customer);
    setSelectedCustomer(draft.selectedCustomer ?? null);
    setLines(draft.lines);
    setPicked(draft.picked);
    setDeliveryOverride(Boolean(draft.deliveryOverride));
    draftRestoredRef.current = true;
    if (draft.initialStatus) {
      initialStatusRef.current = draft.initialStatus;
      setInitialStatusRef.current?.(draft.initialStatus);
    }
    // The delivery-charge effect keys off store/channel/district: point it at
    // the restored combination so it does not "helpfully" recalculate (and
    // clear the override) the values that were just restored.
    lastDeliveryLocationKey.current = `${values.channel}|${restoredStoreId}|${draft.customer?.district ?? ''}`;
    // Revalidate stock against the server — restored lines arrive with no
    // figures, and the picker/table must never act on stored snapshots.
    const stockItemIds = [...new Set(draft.picked.map((line) => line.stockItemId))];
    if (stockItemIds.length > 0) {
      void (async () => {
        const result = await orderPickerStockScopesAction({ stockItemIds, storeId: restoredStoreId });
        if (result.ok) applyScopes(result.data);
      })();
    }
  };

  const { hasDraft: draftRestored, clear: clearDraft } = useLocalDraft<OrderFormDraft>(
    'bms-order-creation-draft',
    buildDraft(),
    restoreDraft,
    {
      enabled: draftEnabled,
      shouldPersist: (draft) => JSON.stringify(draft) !== pristineDraftRef.current?.json,
    },
  );
  draftClearRef.current = clearDraft;

  /** Discard immediately: storage cleared and the form back to a fresh order. */
  const discardDraft = () => {
    clearDraft();
    const pristine = pristineDraftRef.current?.draft;
    form.reset(pristine ? { ...pristine.values, orderDate: toDateInputValue(new Date()) } : undefined);
    resetCustomer();
    setLines([]);
    setPicked([]);
    setAvailable({});
    setDeliveryOverride(false);
    draftRestoredRef.current = false;
    initialStatusRef.current = 'PENDING';
    setInitialStatusRef.current?.('PENDING');
    setErrors({});
  };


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
    // A restored draft's charge (and override flag) is the operator's saved
    // work for the same store/district — leave it exactly as restored.
    if (draftRestoredRef.current) return;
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
    // Consume ONLY after the server confirmed the new order: subtract exactly
    // the ordered quantities, preserving remainders and items added later.
    onOrderCreated: (ordered) => cart.consume(ordered),
    // Clears the creation draft once the server has saved the order (wired to
    // the draft hook below via a ref, since the hooks feed each other).
    onDraftConsumed: () => draftClearRef.current?.(),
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

  // Mirror the submission-owned initial-status state for the draft (above).
  initialStatusRef.current = initialStatus;
  setInitialStatusRef.current = setInitialStatus;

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
    variantDetailByProduct: detailByProduct,
    selectionForLine,
    changeLineVariant,
    channel,
    channelOptions,
    channelUnavailable,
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
    cartEnabled: cart.enabled,
    cartCount: cart.hydrated ? cart.count : 0,
    importCartItems,
    importingCart,
    cartImportIssues,
    removeCartIssue,
    /** True when this mount restored a saved creation draft. */
    draftRestored,
    discardDraft,
  };
}
