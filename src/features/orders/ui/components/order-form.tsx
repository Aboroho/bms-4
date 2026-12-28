'use client';

import { AlertTriangle, ArrowLeft, PackagePlus, Printer, ScanBarcode, ShoppingBag, ShoppingCart, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { FORM_ACTION_BAR_SPACE, MobileFormActions } from '@/components/shared/mobile-form-actions';
import { Input } from '@/components/ui/input';
import { DateInput } from '@/components/ui/date-input';
import { Textarea } from '@/components/ui/textarea';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { FieldRow, FormField } from '@/components/shared/form-field';
import { FormBanner } from '@/components/shared/form-banner';
import { FormStages } from '@/components/shared/form-stages';
import { INTERNAL_STATUS_LABELS } from '@/features/orders/domain/policies/order-status.policy';
import { CustomerPanel } from '@/features/orders/ui/components//customer-panel';
import { OrderLineTable } from '@/features/orders/ui/components//order-line-table';
import { OrderProductPicker } from '@/features/orders/ui/components//order-product-picker';
import { ScanProductDialog } from '@/features/pos/ui/components//scan-product-dialog';
import { formatMoney } from '@/lib/money';
import { payableAfterAdvance } from '@/features/orders/domain/pricing';
import { nextBusinessDateInput } from '@/features/orders/domain/hold-until';
import type { FormValues } from '@/features/orders/ui/forms/order-form-schema';
import { useOrderForm } from '@/features/orders/ui/hooks/use-order-form';
import type { OrderFormProps } from '@/features/orders/ui/forms/order-form-schema';
import { can } from '@/lib/auth/authorize';

export type { ExchangeContext, OrderFormInitial } from '@/features/orders/ui/forms/order-form-schema';

export function OrderForm(props: OrderFormProps) {
  const {
    router,
    isEdit,
    editReason,
    setEditReason,
    lines,
    picked,
    pickerOpen,
    setPickerOpen,
    scanOpen,
    setScanOpen,
    setInStoreConfirmed,
    showInStoreDialog,
    setShowInStoreDialog,
    pendingOrders,
    checkingPending,
    pendingDialogOpen,
    setPendingDialogOpen,
    customer,
    setCustomer,
    selectedCustomer,
    errors,
    setErrors,
    serverError,
    pending,
    submitIntent,
    chooseIntent,
    setInitialStatus,
    effectiveInitialStatus,
    forceCreateRef,
    form,
    storeId,
    totals,
    applyScopes,
    applyPicked,
    applyLines,
    handleScanAdd,
    variantDetailByProduct,
    selectionForLine,
    changeLineVariant,
    channel,
    channelOptions,
    channelUnavailable,
    inStore,
    holdUntilValue,
    shortLines,
    combinedShort,
    transferResolvable,
    visibleLoaded,
    visibleScope,
    unlinkCustomer,
    pickCustomer,
    sendOrder,
    submitOrder,
    onSubmit,
    advance,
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
    cartEnabled,
    cartCount,
    importCartItems,
    importingCart,
    cartImportIssues,
    removeCartIssue,
    draftRestored,
    discardDraft,
  } = useOrderForm(props);
  return (
    /*
     * The bottom padding on small screens is room for the fixed action bar: without
     * it the last field of the sidebar sits underneath the bar and cannot be
     * tapped.
     *
     * The two-column page layout starts at xl, not lg: at lg widths the fixed
     * 360px summary column squeezes the form column below FieldRow's pairing
     * width, stacking fields (Store/Channel) that easily fit side by side.
     */
    <form onSubmit={onSubmit} className={`grid gap-5 xl:grid-cols-[1fr_360px] ${FORM_ACTION_BAR_SPACE}`} noValidate>
      {draftRestored ? (
        <div className="xl:col-span-2" role="status">
          <FormBanner
            tone="info"
            title="Unsaved draft restored"
            description={
              <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <span>Your previous order details on this device were recovered. Stock availability has been re-checked.</span>
                <Button type="button" size="sm" variant="outline" className="h-7 px-2 text-xs" onClick={discardDraft}>
                  Discard draft
                </Button>
              </span>
            }
          />
        </div>
      ) : null}
      {serverError ? (
        <div className="xl:col-span-2">
          {/*
            The banner lives at the top of the form, not in the sidebar. On a
            phone the sidebar is far below the button that was pressed, so a
            failure there was easy to miss — the form simply appeared to do
            nothing.
          */}
          <FormBanner
            title={isEdit ? 'Could not update order' : 'Could not create order'}
            description={serverError}
          />
        </div>
      ) : null}
      <div className="space-y-5 xl:col-span-2">
        <FormStages stages={stages} />
      </div>
      <div className="space-y-5">
        <Card id="stage-setup" className="scroll-mt-32">
          <CardHeader>
            <CardTitle className="text-base">1. Order setup</CardTitle>
          </CardHeader>
          {/*
            Order setup is two explicit rows of two fields — Store with Channel,
            then Order date with Hold until — laid out by the width available to
            the card (FieldRow): paired while they fit comfortably, each field
            full-width on its own row when they do not (a phone), so long store
            names are never squeezed into half a row. A counter sale has no Hold
            until field, so Order date takes the whole second row; Start as
            always sits below both rows.
          */}
          <CardContent>
            <FieldRow className="gap-x-3 gap-y-4 sm:gap-x-4">
            <FormField
              id="storeId"
              label="Store"
              required
              description={isEdit ? 'An order cannot move between stores once stock is reserved.' : 'Reserves stock from this store.'}
            >
              <Select value={storeId} onValueChange={(value) => form.setValue('storeId', value)} disabled={isEdit || stores.length <= 1}>
                <SelectTrigger id="storeId" className="w-full">
                  <SelectValue placeholder="Choose store" />
                </SelectTrigger>
                <SelectContent>
                  {stores.map((store) => (
                    <SelectItem key={store.id} value={store.id}>
                      {store.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </FormField>
            <FormField
              id="channel"
              label="Channel"
              required
              description={
                channelUnavailable
                  ? 'Your role has no order channel enabled at this store yet. Ask an administrator to grant one in Roles & Permissions.'
                  : undefined
              }
            >
              <Select
                value={channelOptions.length === 0 ? '' : form.watch('channel')}
                onValueChange={(value) => form.setValue('channel', value as FormValues['channel'])}
                disabled={initial?.channel === 'WEBSITE' || exchange?.channel === 'WEBSITE' || channelOptions.length <= 1}
              >
                <SelectTrigger id="channel" className="w-full">
                  <SelectValue placeholder={channelOptions.length === 0 ? 'No channel available' : undefined} />
                </SelectTrigger>
                <SelectContent>
                  {channelOptions.map((channel) => (
                    <SelectItem key={channel.value} value={channel.value}>
                      {channel.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </FormField>
            <FormField
              id="orderDate"
              label="Order date"
              required
              // With Hold until hidden for a counter sale, Order date spans the
              // whole row rather than leaving an empty column beside it.
              className={inStore ? 'col-span-full' : undefined}
              description={isEdit ? 'The placed date is fixed after the order is created.' : 'Business date when this order was placed.'}
            >
              <DateInput id="orderDate" readOnly={isEdit} {...form.register('orderDate')} />
            </FormField>
            {!inStore ? (
              <FormField
                id="holdUntil"
                label="Hold until"
                optionalLabel="optional"
                description="Requested delivery date. Starts On hold unless Pre-order is chosen; leave blank for none."
                error={errors.holdUntil}
              >
                <DateInput
                  id="holdUntil"
                  min={nextBusinessDateInput()}
                  aria-invalid={Boolean(errors.holdUntil)}
                  {...form.register('holdUntil', { onChange: () => setErrors((previous) => ({ ...previous, holdUntil: '' })) })}
                />
              </FormField>
            ) : null}
            {/*
              Status on creation, for orders that ship only. A counter sale hands
              the goods over there and then, so holding it or pre-ordering it are
              not things that can happen; the service refuses both regardless of
              what a client sends.
            */}
            {!inStore && !isEdit && !exchange ? (
              <FormField
                id="initialStatus"
                label="Start as"
                className="col-span-full"
                hint={combinedShort
                  ? 'Pre-order: a line cannot be covered from any store you may draw stock from. No stock is reserved.'
                  : transferResolvable
                    ? 'On hold: the selected store is short but another of your stores can cover it, so a Store transfer requested label is attached. On hold reserves nothing.'
                    : holdUntilValue
                      ? 'A Hold until date starts the order On hold unless you explicitly choose Pre-order. On hold and Pre-order reserve no stock.'
                      : 'Choose Pending, On hold or Pre-order. Pre-orders do not reserve stock or confirm automatically.'}
              >
                <Select
                  value={effectiveInitialStatus}
                  onValueChange={(value) => setInitialStatus(value as 'PENDING' | 'PRE_ORDER' | 'ON_HOLD')}
                  disabled={shortLines.length > 0 && !holdUntilValue}
                >
                  <SelectTrigger id="initialStatus" disabled={shortLines.length > 0 && !holdUntilValue}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="PENDING" disabled={Boolean(holdUntilValue)}>Pending (default)</SelectItem>
                    <SelectItem value="PRE_ORDER">Pre-order</SelectItem>
                    <SelectItem value="ON_HOLD">On hold</SelectItem>
                  </SelectContent>
                </Select>
              </FormField>
            ) : null}
            </FieldRow>
          </CardContent>
          {inStore ? (
            <div className="mx-6 mb-4 rounded-md border border-info/40 bg-info/5 p-2 text-xs">
              In-store orders are marked Delivered, fully paid, and stock is deducted immediately. No courier is used.
            </div>
          ) : null}
        </Card>

        <Card id="stage-customer" className="scroll-mt-32">
          <CardHeader>
            <CardTitle className="text-base">2. Customer &amp; delivery</CardTitle>
          </CardHeader>
          <CardContent>
            <CustomerPanel
              detailsOptional={inStore}
              storeId={storeId}
              checkDeliveryHistory={!isEdit}
              name={customer.name}
              phone={customer.phone}
              altPhone={customer.altPhone}
              address={customer.address}
              district={customer.district}
              upazila={customer.upazila}
              note={customer.note}
              errors={errors}
              onChange={(field, value) => {
                const map: Record<string, keyof typeof customer> = {
                  customerName: 'name',
                  customerPhone: 'phone',
                  customerAltPhone: 'altPhone',
                  deliveryAddress: 'address',
                  deliveryDistrict: 'district',
                  deliveryUpazila: 'upazila',
                  deliveryNote: 'note',
                };
                setCustomer((previous) => ({
                  ...previous,
                  [map[field] ?? 'note']: value,
                }));
              }}
              onPick={pickCustomer}
              customerId={customer.id}
              selectedCustomer={selectedCustomer}
              onClearCustomer={unlinkCustomer}
              saveCustomer={customer.saveCustomer}
              onSaveCustomerChange={(value) =>
                setCustomer((previous) => ({
                  ...previous,
                  saveCustomer: value,
                }))
              }
            />
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex-row flex-wrap items-center justify-between gap-2">
            <CardTitle className="text-base">Items</CardTitle>
            <div className="flex flex-wrap items-center gap-2">
              {/*
                The staff-cart import: available whenever the cart has items,
                on any new order — the checkout entry (/orders/new?fromCart=1)
                merely triggers this same action automatically once. Importing
                never consumes the cart; only a successful order creation does.
              */}
              {!isEdit && cartEnabled && cartCount > 0 ? (
                <Button type="button" size="sm" variant="outline" onClick={() => void importCartItems()} disabled={importingCart} data-testid="add-cart-items">
                  <ShoppingCart className="size-4" /> {importingCart ? 'Adding cart items…' : `Add cart items (${cartCount})`}
                </Button>
              ) : null}
              <Button type="button" size="sm" variant="outline" className="hidden md:inline-flex" onClick={() => setScanOpen(true)} disabled={!storeId}>
                <ScanBarcode className="size-4" /> Scan product
              </Button>
              <Button type="button" size="sm" variant="outline" onClick={() => setPickerOpen(true)}>
                <PackagePlus className="size-4" /> Add products
              </Button>
            </div>
          </CardHeader>
          <CardContent className="space-y-2" id="stage-items">
            {/*
              Cart items the server refused (gone, inactive, or out of stock at
              this store): named individually so staff can remove them from the
              cart instead of wondering why the import came up short.
            */}
            {cartImportIssues.length > 0 ? (
              <div className="rounded-md border border-warning/40 bg-warning/10 px-3 py-2 text-xs" role="status" data-testid="cart-import-issues">
                <p className="flex items-center gap-1.5 font-semibold">
                  <AlertTriangle className="size-3.5 shrink-0" aria-hidden />
                  {cartImportIssues.length} cart item{cartImportIssues.length === 1 ? ' was' : 's were'} not added
                </p>
                <ul className="mt-1.5 space-y-1.5">
                  {cartImportIssues.map((issue) => (
                    <li key={issue.stockItemId} className="flex items-start justify-between gap-2">
                      <span className="min-w-0">
                        <span className="font-medium">{issue.productTitle}</span>{' '}
                        <span className="font-mono">{issue.sku}</span> × {issue.quantity} — {issue.message}
                      </span>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="h-6 shrink-0 px-2 text-xs"
                        onClick={() => removeCartIssue(issue.stockItemId)}
                        aria-label={`Remove ${issue.sku} from the cart`}
                      >
                        <X className="size-3" /> Remove from cart
                      </Button>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
            {/*
              The pre-order consequence, stated at the top of the section that
              caused it. The count is derived from the lines every render, so it
              always describes the basket in front of you.
            */}
            {shortLines.length > 0 ? (
              <div
                className={`flex items-start gap-2 rounded-md border px-3 py-2 text-xs ${combinedShort ? 'border-destructive/40 bg-destructive/10' : 'border-info/40 bg-info/10'}`}
                role="status"
              >
                <AlertTriangle className={`mt-0.5 size-3.5 shrink-0 ${combinedShort ? 'text-destructive' : 'text-info'}`} aria-hidden />
                <div className="min-w-0">
                  <p>
                    <span className="font-semibold">
                      {shortLines.length} line item{shortLines.length === 1 ? '' : 's'} exceed available stock
                      {combinedShort ? ' anywhere you can draw stock from' : ' at this store'}.
                    </span>{' '}
                    {!visibleLoaded ? (
                      <>Checking stock across your assigned stores; the server decides the opening status.</>
                    ) : combinedShort ? (
                      <>The order will be created as <span className="font-medium">Pre-order</span> — no other store of yours can cover it, and nothing is reserved.</>
                    ) : (
                      <>The order will start <span className="font-medium">On hold</span> with a <span className="font-medium">Store transfer requested</span> label, because another of your stores holds the stock. On hold reserves nothing.</>
                    )}
                  </p>
                  <ul className="mt-1 list-disc pl-4">
                    {shortLines.map((line) => {
                      const required = Number(line.quantity) || 0;
                      const availableNow = Math.max(0, line.available ?? 0);
                      const visibleNow = visibleScope[line.stockItemId];
                      const combined = visibleNow !== undefined
                        ? `${visibleNow} across your assigned stores`
                        : 'checking other stores';
                      return (
                        <li key={line.key}>
                          {line.title} ({line.sku}): required {required}, {availableNow} here ({combined}).
                        </li>
                      );
                    })}
                  </ul>
                </div>
              </div>
            ) : null}
            {lines.length === 0 ? (
              <div className="rounded-lg border border-dashed p-8 text-center">
                <p className="text-sm font-medium">No items yet</p>
                <p className="mt-1 text-xs text-muted-foreground">Use “Add products” to choose variants and quantities.</p>
              </div>
            ) : (
              <OrderLineTable
                lines={lines}
                onChange={applyLines}
                inStore={inStore}
                storeName={stores.find((store) => store.id === storeId)?.name ?? 'this store'}
                hideLineDiscounts={!isEdit}
                onAttributeChange={isEdit ? undefined : changeLineVariant}
                variantDetailByProduct={isEdit ? undefined : variantDetailByProduct}
                selectionForLine={isEdit ? undefined : selectionForLine}
              />
            )}
            {inStore ? (
              <p className="text-xs text-muted-foreground">
                An in-store sale is limited to the stored Available quantity at this store. On save the units move straight from Available to Complete and the order is marked Delivered and fully paid.
              </p>
            ) : null}
            {errors.lines ? (
              <p className="text-xs font-medium text-destructive" role="alert">
                {errors.lines}
              </p>
            ) : null}
          </CardContent>
        </Card>
      </div>

      <OrderProductPicker
        open={pickerOpen}
        onOpenChange={setPickerOpen}
        storeId={storeId}
        channel={channel}
        lines={picked}
        onLinesChange={applyPicked}
        onStockScopesChange={applyScopes}
        categories={categories}
        brands={brands}
      />
      <ScanProductDialog
        open={scanOpen}
        onOpenChange={setScanOpen}
        storeId={storeId}
        inStore={inStore}
        onAdd={handleScanAdd}
      />

      <div className="space-y-4 xl:sticky xl:top-20 xl:self-start">
        <Card id="stage-payment" className="scroll-mt-32">
          <CardHeader>
            <CardTitle className="text-base">4. Payment summary</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3 text-sm">
            <div className="flex justify-between">
              <span className="text-muted-foreground">Items gross</span>
              <span className="tabular-nums">{formatMoney(totals.grossAmount)}</span>
            </div>
            {isEdit ? (
              <div className="flex justify-between">
                <span className="text-muted-foreground">Line discounts</span>
                <span className="tabular-nums">−{formatMoney(totals.lineDiscountTotal)}</span>
              </div>
            ) : null}
            {!inStore ? (
              <FormField
                id="deliveryCharge"
                label="Delivery charge (৳)"
                description="Billed to the customer. Courier charges are tracked separately."
              >
                {/* Input and its Override/Restore button share one row at every width. */}
                <div className="flex items-stretch gap-2">
                  <Input
                    id="deliveryCharge"
                    inputMode="decimal"
                    className="min-w-0 flex-1 text-right tabular-nums"
                    readOnly={!canOverrideDeliveryCharge || !deliveryOverride}
                    aria-describedby="delivery-charge-source"
                    {...form.register('deliveryCharge')}
                    onChange={(event) => {
                      form.register('deliveryCharge').onChange(event);
                      // Typing while unlocked is the deliberate override.
                      if (canOverrideDeliveryCharge) setDeliveryOverride(true);
                    }}
                  />
                  {canOverrideDeliveryCharge ? (
                    deliveryOverride ? (
                      <Button
                        type="button"
                        variant="outline"
                        className="shrink-0 whitespace-nowrap px-2.5 text-xs sm:text-sm"
                        aria-label="Restore calculated delivery charge"
                        title="Restore calculated amount"
                        onClick={restoreCalculatedDelivery}
                      >
                        Restore
                      </Button>
                    ) : (
                      <Button
                        type="button"
                        variant="outline"
                        className="shrink-0 whitespace-nowrap px-2.5 text-xs sm:text-sm"
                        aria-label="Override delivery charge"
                        title="Override calculated amount"
                        onClick={() => setDeliveryOverride(true)}
                      >
                        Override
                      </Button>
                    )
                  ) : null}
                </div>
                <p id="delivery-charge-source" className="text-xs text-muted-foreground">
                  {deliveryOverride
                    ? `Manual override — replaces the ${deliveryRateCard?.storeName ?? 'store'} rate for this order.`
                    : calculatedDeliveryCharge
                      ? `Calculated from ${deliveryRateCard?.storeName ?? 'the selected store'} for ${customer.district || 'the selected district'}.`
                      : 'Choose a store and district to calculate the delivery charge.'}
                </p>
              </FormField>
            ) : null}
            <FieldRow columnsAt="compact" className="gap-2">
              <FormField id="orderDiscountType" label="Order discount">
                <Select
                  value={form.watch('orderDiscountType')}
                  onValueChange={(value) => form.setValue('orderDiscountType', value as 'FIXED' | 'PERCENT')}
                >
                  <SelectTrigger id="orderDiscountType">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="FIXED">৳ off</SelectItem>
                    <SelectItem value="PERCENT">% off</SelectItem>
                  </SelectContent>
                </Select>
              </FormField>
              <FormField id="orderDiscountValue" label="Amount">
                <Input
                  id="orderDiscountValue"
                  inputMode="decimal"
                  className="text-right tabular-nums"
                  {...form.register('orderDiscountValue')}
                />
              </FormField>
            </FieldRow>
            {totals.orderDiscountAmount.greaterThan(0) ? (
              <div className="flex justify-between text-muted-foreground">
                <span>Order discount</span>
                <span className="tabular-nums">−{formatMoney(totals.orderDiscountAmount)}</span>
              </div>
            ) : null}
            <div className="flex justify-between border-t pt-2 text-base font-semibold">
              <span>Customer pays</span>
              <span className="tabular-nums">{formatMoney(totals.customerCollectable)}</span>
            </div>
            {inStore ? (
              <div className="flex justify-between rounded-md bg-muted/40 px-2 py-1.5 text-xs">
                <span className="text-muted-foreground">Amount paid (automatic)</span>
                <span className="font-medium tabular-nums">{formatMoney(totals.customerCollectable)}</span>
              </div>
            ) : (
              <>
                <FormField id="amountPaid" label="Advance / already paid (৳)" description="Cannot exceed the amount payable.">
                  <Input id="amountPaid" inputMode="decimal" className="text-right tabular-nums" {...form.register('amountPaid')} />
                </FormField>
                {advance.greaterThan(0) ? (
                  // The advance is money already in hand, so it is not collected
                  // again at the door. Showing both numbers makes the courier's
                  // COD amount unambiguous.
                  <div className="space-y-1 rounded-md border border-success/30 bg-success/5 px-2 py-1.5 text-xs">
                    <div className="flex justify-between">
                      <span className="text-muted-foreground">Advance received now</span>
                      <span className="font-medium tabular-nums">−{formatMoney(advance)}</span>
                    </div>
                    <div className="flex justify-between font-semibold">
                      <span>Collect on delivery</span>
                      <span className="tabular-nums">
                        {formatMoney(
                          payableAfterAdvance({
                            customerCollectable: totals.customerCollectable,
                            amountPaid: advance,
                          }),
                        )}
                      </span>
                    </div>
                  </div>
                ) : null}
              </>
            )}
            {isEdit && requiresEditReason ? (
              <FormField id="editReason" label="Reason for restricted edit" required description="Recorded with the order edit for audit. Enter at least 5 characters.">
                <Textarea
                  id="editReason"
                  rows={2}
                  maxLength={500}
                  value={editReason}
                  onChange={(event) => setEditReason(event.target.value)}
                  required
                />
              </FormField>
            ) : null}
            <FormField id="internalNote" label="Internal note" description="Visible to staff only.">
              <Textarea id="internalNote" rows={2} {...form.register('internalNote')} />
            </FormField>
            {!inStore ? (
              <FormField id="courierNote" label="Courier note" description="Printed for the courier — keep it short and useful.">
                <Textarea id="courierNote" rows={2} maxLength={250} {...form.register('courierNote')} />
              </FormField>
            ) : null}
          </CardContent>
        </Card>
        {missing.length > 0 ? (
          <div className="rounded-lg border border-info/40 bg-info/5 px-3 py-2 text-xs text-muted-foreground">
            <span className="font-medium text-foreground">Still needed:</span> {missing.join(', ')}.
          </div>
        ) : null}
        <div className="flex flex-col gap-2">
          {/* The desktop pair; on a phone the bar below does the same job. */}
          <div className="hidden flex-col gap-2 lg:flex">
            {inStore && !isEdit && !exchange && canPrintInvoice ? (
              <Button type="submit" loading={(pending || checkingPending) && submitIntent === 'save-print'} onClick={() => chooseIntent('save-print')} disabled={pending || checkingPending}>
                {!pending && !checkingPending ? <Printer className="size-4" /> : null}{' '}
                {pending || checkingPending
                  ? checkingPending ? 'Checking open orders…' : 'Creating order…'
                  : 'Create & Print Invoice'}
              </Button>
            ) : null}
            <Button type="submit" variant={inStore && !isEdit && !exchange && canPrintInvoice ? 'secondary' : 'default'} loading={(pending || checkingPending) && submitIntent === 'save'} onClick={() => chooseIntent('save')} disabled={pending || checkingPending || (isEdit && requiresEditReason && editReason.trim().length < 5)}>
              {!pending && !checkingPending ? <ShoppingBag className="size-4" /> : null}{' '}
              {pending || checkingPending
                ? checkingPending
                  ? 'Checking open orders…'
                  : isEdit
                    ? 'Saving…'
                    : 'Creating order…'
                : isEdit
                  ? 'Save changes'
                  : 'Create order'}
            </Button>
            {!isEdit ? (
              <Button
                type="submit"
                variant="secondary"
                loading={pending && submitIntent === 'another'}
                onClick={() => chooseIntent('another')}
                disabled={pending || checkingPending}
              >
                {pending && submitIntent === 'another' ? 'Saving…' : 'Save & Create New'}
              </Button>
            ) : null}
            <p className="text-center text-xs text-muted-foreground">
              {isEdit
                ? 'Saving re-prices the lines and reconciles stock reservations. Courier booking stays a separate step.'
                : inStore && !exchange
                  ? 'In-store sales are saved as delivered and fully paid. "Create & Print Invoice" saves first, then opens the thermal invoice.'
                  : 'Creating an order reserves stock. It does not book a courier — that is a separate step.'}
            </p>
            <Button type="button" variant="outline" onClick={() => router.back()}>
              Cancel
            </Button>
          </div>
        </div>
      </div>

      {/*
       * The sidebar sits below every section on a phone, so "Create order" ended
       * up at the bottom of a long scroll after the staff had already checked the
       * totals. This bar keeps the primary action on screen the whole way down,
       * and carries the same submit intent so nothing about the flow changes.
       */}
      <MobileFormActions>
        {/* Three labelled buttons do not fit across a 320 px phone; cancel keeps its
            meaning as an icon with an accessible name. */}
        <Button
          type="button"
          variant="ghost"
          size="icon"
          onClick={() => router.back()}
          aria-label="Cancel and go back"
          title="Cancel and go back"
          className="shrink-0"
        >
          <ArrowLeft className="size-5" aria-hidden />
        </Button>
        {!isEdit ? (
          <Button
            type="submit"
            variant="secondary"
            loading={pending && submitIntent === 'another'}
            onClick={() => chooseIntent('another')}
            disabled={pending || checkingPending}
            className="shrink-0"
          >
            {pending && submitIntent === 'another' ? 'Saving…' : 'Save & New'}
          </Button>
        ) : null}
        {inStore && !isEdit && !exchange && canPrintInvoice ? (
          <Button
            type="submit"
            variant="secondary"
            loading={(pending || checkingPending) && submitIntent === 'save'}
            onClick={() => chooseIntent('save')}
            disabled={pending || checkingPending}
            className="shrink-0"
          >
            {pending && submitIntent === 'save' ? 'Creating…' : 'Create'}
          </Button>
        ) : null}
        <Button
          type="submit"
          loading={(pending || checkingPending) && (inStore && !isEdit && !exchange && canPrintInvoice ? submitIntent === 'save-print' : submitIntent === 'save')}
          onClick={() => chooseIntent(inStore && !isEdit && !exchange && canPrintInvoice ? 'save-print' : 'save')}
          disabled={pending || checkingPending || (isEdit && requiresEditReason && editReason.trim().length < 5)}
          className="min-w-0 flex-1"
        >
          {!pending && !checkingPending ? (inStore && !isEdit && !exchange && canPrintInvoice ? <Printer className="size-4" /> : <ShoppingBag className="size-4" />) : null}{' '}
          {pending || checkingPending
            ? checkingPending
              ? 'Checking…'
              : isEdit
                ? 'Saving…'
                : 'Creating…'
            : isEdit
              ? 'Save changes'
              : inStore && !exchange && canPrintInvoice
                ? 'Create & Print'
                : 'Create order'}
        </Button>
      </MobileFormActions>

      <Dialog open={pendingDialogOpen} onOpenChange={setPendingDialogOpen}>
        {/* @mobile-ok a short confirmation with two buttons; a drawer would be heavier than the decision */}
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>This number already has an open order</DialogTitle>
            <DialogDescription>
              {pendingOrders?.length === 1
                ? 'One order on this phone is still in progress.'
                : `${pendingOrders?.length ?? 0} orders on this phone are still in progress.`}{' '}
              Taking another may send two parcels or reserve the stock twice. Open the existing order to add to it, or create this one
              anyway.
            </DialogDescription>
          </DialogHeader>
          <ul className="space-y-1.5">
            {(pendingOrders ?? []).map((order) => (
              <li key={order.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md border px-2.5 py-2 text-sm">
                <div className="min-w-0">
                  <p className="font-mono text-sm font-medium">{order.code}</p>
                  <p className="text-xs text-muted-foreground">
                    {INTERNAL_STATUS_LABELS[order.status as keyof typeof INTERNAL_STATUS_LABELS] ?? order.status} ·{' '}
                    {formatMoney(order.total)} · {order.storeName} · {order.customerName}
                  </p>
                </div>
                <Button type="button" size="sm" variant="outline" onClick={() => router.push(`/orders/${order.id}`)}>
                  Edit that order
                </Button>
              </li>
            ))}
          </ul>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setPendingDialogOpen(false)}>
              Go back
            </Button>
            <Button
              type="button"
              variant="destructive"
              onClick={() => {
                setPendingDialogOpen(false);
                forceCreateRef.current = true;
                // Re-run the normal submit path with the warning acknowledged.
                void submitOrder();
              }}
            >
              Create anyway
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={showInStoreDialog} onOpenChange={setShowInStoreDialog}>
        {/* @mobile-ok a confirmation listing a handful of lines before an irreversible sale */}
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Mark this sale as delivered now?</DialogTitle>
            <DialogDescription>
              This order will be marked Delivered and stock will be deducted from{' '}
              {stores.find((store) => store.id === storeId)?.name ?? 'this store'} now.
            </DialogDescription>
          </DialogHeader>
          <div className="max-h-40 space-y-1 overflow-y-auto rounded-md border p-2 text-xs">
            {lines.map((line) => (
              <p key={line.key} className="flex justify-between gap-2">
                <span className="min-w-0 flex-1 break-words">
                  {line.title}
                  {line.variantLabel ? ` · ${line.variantLabel}` : ''}
                </span>
                <span className="tabular-nums">
                  {line.quantity} × {formatMoney(line.unitPrice)}
                </span>
              </p>
            ))}
          </div>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => setShowInStoreDialog(false)}>
              Cancel
            </Button>
            <Button
              type="button"
              onClick={() => {
                setShowInStoreDialog(false);
                setInStoreConfirmed(true);
                // Submitting directly bypasses the gate that just approved it.
                void form.handleSubmit(sendOrder)();
              }}
            >
              Confirm sale
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </form>
  );
}

