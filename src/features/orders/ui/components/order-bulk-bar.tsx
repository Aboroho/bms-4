'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { AlertTriangle, Check, ChevronDown, Copy, Loader2, Send, Truck } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Textarea } from '@/components/ui/textarea';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { ResponsiveDialog } from '@/components/shared/responsive-dialog';
import { DemoConsignmentIdFields } from '@/features/orders/ui/components//demo-consignment-id-fields';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { bulkCourierBookingAction, bulkOrderStatusAction, previewBulkStatusAction } from '@/features/orders/server/actions';
import { allowedOrderTransitions, isManualOrderStatus, ORDER_STATUS_LABELS } from '@/features/orders/domain/policies/order-status.policy';
import type { OrderStatus } from '@prisma/client';
import type { BulkPreview, BulkResult } from '@/features/orders/application/commands/order-bulk';

const BULK_WORKFLOW_ONLY_TARGETS = new Set<OrderStatus>([
  'READY_TO_DISPATCH', 'DELIVERED', 'PARTIALLY_DELIVERED', 'RETURN_PROCESSING', 'RETURNED',
  'DAMAGED', 'EXCHANGE_PROCESSING', 'PARTIALLY_EXCHANGED', 'EXCHANGED', 'MIXED',
]);

/**
 * Bulk order bar (spec 7.2).
 *
 * Every bulk action lives in this one bar and stays visible: an action the
 * current selection cannot perform is disabled with the reason next to it,
 * never hidden. The Change Status dialog is a preview, not a promise — it
 * reports what is eligible and what is blocked *before* anything is written,
 * and the backend refuses the whole set when any selected order is blocked.
 */
export function OrderBulkBar({
  orderIds,
  currentStatuses,
  orderCodes,
  demoCourierActive,
  canBookCourier,
  canChangeStatus,
  canOverride,
  allowedTargets,
  activeStatusLabel,
  sendAll,
  confirmAll,
  dispatchAll,
  bulkPrint,
  printAll,
  selected,
  onSelectedChange,
}: {
  orderIds: string[];
  /** Status of every selectable order, so the target list is never empty before a preview. */
  currentStatuses: Record<string, OrderStatus>;
  /** Human-readable order IDs shown in the demo courier bulk form. */
  orderCodes: Record<string, string>;
  /** Whether the default courier is currently the development demo provider. */
  demoCourierActive: boolean;
  canBookCourier: boolean;
  canChangeStatus: boolean;
  canOverride: boolean;
  /** Normal workflow targets the current user is permitted to request. */
  allowedTargets: OrderStatus[];
  /** Status scope of the currently displayed results, for clear toolbar context. */
  activeStatusLabel: string;
  /** Confirmed-filter sweep rendered alongside the other bulk actions. */
  sendAll?: React.ReactNode;
  /** Pending-filter "Mark all as confirmed" sweep. */
  confirmAll?: React.ReactNode;
  /** Packaged-filter "Mark all as dispatched" sweep. */
  dispatchAll?: React.ReactNode;
  /** Bulk Print (courier invoice labels) — its own selection dialog, unchanged. */
  bulkPrint?: React.ReactNode;
  /** Print-all sweep for the Ready-to-dispatch filter; independent of selection. */
  printAll?: React.ReactNode;
  /**
   * Shared selection state, owned by the list's client surface (not the DOM):
   * the card checkboxes and this bar read and write the same list of ids.
   */
  selected: string[];
  onSelectedChange: (ids: string[]) => void;
}) {
  const router = useRouter();
  const [booking, setBooking] = React.useState(false);
  const [bookingDialogOpen, setBookingDialogOpen] = React.useState(false);
  const [bookingOrderIds, setBookingOrderIds] = React.useState<string[]>([]);
  const [consignmentIds, setConsignmentIds] = React.useState<Record<string, string>>({});
  const [statusOpen, setStatusOpen] = React.useState(false);
  const [target, setTarget] = React.useState<OrderStatus | ''>('');
  const [override, setOverride] = React.useState(false);
  const [reason, setReason] = React.useState('');
  const [preview, setPreview] = React.useState<BulkPreview | null>(null);
  const [previewing, setPreviewing] = React.useState(false);
  const [applying, setApplying] = React.useState(false);
  const [rackOutConfirmed, setRackOutConfirmed] = React.useState(false);
  const [result, setResult] = React.useState<BulkResult | null>(null);
  const [showBlocked, setShowBlocked] = React.useState(false);
  const [showFailed, setShowFailed] = React.useState(false);

  /*
   * Only a confirmed order can go to a courier: the parcel has to exist before it
   * can be booked. Selecting anything else used to fail per order after the fact;
   * now the button says so up front.
   */
  const confirmedSelected = selected.filter((id) => currentStatuses[id] === 'CONFIRMED');
  const bookableSelected = confirmedSelected.length;
  const allSelected = orderIds.length > 0 && selected.length === orderIds.length;
  // Select-all and clear act on the shared selection state, which flows back
  // down to the controlled card checkboxes — no DOM writes anywhere.
  const toggleAll = () => {
    onSelectedChange(allSelected ? [] : orderIds);
  };

  const clearSelection = () => {
    onSelectedChange([]);
  };

  const runPreview = React.useCallback(
    async (nextTarget: OrderStatus, isOverride: boolean) => {
      setPreviewing(true);
      const response = await previewBulkStatusAction({ orderIds: selected, target: nextTarget, override: isOverride });
      setPreviewing(false);
      if (response.ok) {
        setPreview(response.data);
        return;
      }
      setPreview(null);
      toast.error(response.error);
    },
    [selected],
  );

  const chooseTarget = (value: string) => {
    if (value === '__override__') {
      setOverride(true);
      setRackOutConfirmed(false);
      setTarget('');
      setPreview(null);
      return;
    }
    setOverride(false);
    setRackOutConfirmed(false);
    const nextTarget = value as OrderStatus;
    setTarget(nextTarget);
    setPreview(null);
    void runPreview(nextTarget, false);
  };

  const chooseOverrideTarget = (value: string) => {
    const nextTarget = value as OrderStatus;
    setRackOutConfirmed(false);
    setTarget(nextTarget);
    setPreview(null);
    void runPreview(nextTarget, true);
  };

  // Routine workflow moves need no reason; an override or a cancellation does.
  const reasonRequired = override || target === 'CANCELLED';
  const requiresRackOutConfirmation = target === 'DISPATCHED' && Boolean(preview?.eligible.some((entry) => entry.from === 'READY_TO_DISPATCH'));

  /**
   * Statuses every selected order can reach without an override, computed
   * locally from the shared transition matrix.
   *
   * The dialog used to open with an empty dropdown because this list only
   * arrived with a preview, and a preview needs a target — a deadlock. The
   * matrix is the same one the service enforces, so the choices are identical
   * and the preview still decides who is eligible.
   */
  const commonTargets = React.useMemo(() => {
    const selectedStatuses = selected.map((id) => currentStatuses[id]).filter(Boolean);
    if (selectedStatuses.length === 0) return [] as OrderStatus[];
    const [first, ...rest] = selectedStatuses;
    const mixesReadyAndPackaged = selectedStatuses.includes('READY_TO_DISPATCH') && selectedStatuses.includes('PACKAGED');
    return allowedOrderTransitions(first).filter(
      (status) => status !== first && !BULK_WORKFLOW_ONLY_TARGETS.has(status) && !(mixesReadyAndPackaged && status === 'DISPATCHED') && rest.every((from) => allowedOrderTransitions(from).includes(status)),
    );
  }, [selected, currentStatuses]);
  const permittedCommonTargets = commonTargets.filter((status) => allowedTargets.includes(status));
  const selectableTargets = (preview?.reachable.length ? preview.reachable : commonTargets)
    .filter((status) => allowedTargets.includes(status));
  const canChangeSelectedStatus = selected.length > 0 && canChangeStatus && (permittedCommonTargets.length > 0 || canOverride);

  const apply = async () => {
    if (!target) return;
    setApplying(true);
    const response = await bulkOrderStatusAction({
      orderIds: selected,
      target,
      reason: reason.trim() || null,
      override,
      confirmRackOutWarning: rackOutConfirmed,
    });
    setApplying(false);
    if (!response.ok) {
      toast.error(response.error);
      return;
    }
    setResult(response.data);
    setStatusOpen(false);
    setTarget('');
    setOverride(false);
    setReason('');
    setPreview(null);
    if (response.data.updated.length > 0) clearSelection();
    router.refresh();
  };

  const bookAll = async (
    orderIds = confirmedSelected,
    ids = consignmentIds,
  ) => {
    setBooking(true);
    // Only confirmed orders are sent: the server would reject the rest anyway,
    // and a partial failure list is a worse experience than booking the ones
    // that can go.
    const response = await bulkCourierBookingAction({
      orderIds,
      ...(demoCourierActive ? { consignmentIds: ids } : {}),
    });
    setBooking(false);
    if (!response.ok) {
      toast.error(response.error);
      return;
    }
    setBookingDialogOpen(false);
    setResult(response.data);
    setShowFailed(false);
    if (response.data.updated.length > 0) clearSelection();
    router.refresh();
  };

  const startCourierBooking = () => {
    setResult(null);
    setShowFailed(false);
    if (!demoCourierActive) {
      void bookAll(confirmedSelected, {});
      return;
    }
    const orderIdsForBooking = [...confirmedSelected];
    setBookingOrderIds(orderIdsForBooking);
    setConsignmentIds(Object.fromEntries(orderIdsForBooking.map((id) => [id, ''])));
    setBookingDialogOpen(true);
  };

  const bookingOrders = bookingOrderIds.map((id) => ({ id, code: orderCodes[id] ?? id }));
  const bookingIdsComplete = bookingOrderIds.length > 0 && bookingOrderIds.every((id) => Boolean(consignmentIds[id]?.trim()));

  const copyFailed = async () => {
    if (!result) return;
    const text = result.failed.map((entry) => `${entry.code}: ${entry.reason}`).join('\n');
    try {
      await navigator.clipboard.writeText(text);
      toast.success('Failure list copied.');
    } catch {
      toast.error('Could not copy to the clipboard.');
    }
  };

  const hasSelectionUi = (canBookCourier || canChangeStatus) && orderIds.length > 0;
  const hasAnyAction = hasSelectionUi || Boolean(sendAll) || Boolean(confirmAll) || Boolean(dispatchAll) || Boolean(bulkPrint) || Boolean(printAll);
  if (!hasAnyAction) return null;

  /*
   * An action the current selection cannot perform stays on screen, disabled,
   * with the reason beside it. Hiding it left people unable to tell whether the
   * feature existed, and a partly-executed bulk action was never acceptable.
   */
  const statusDisabledReason = !canChangeStatus
    ? 'You do not have permission to change order status.'
    : selected.length === 0
      ? 'Select orders on this page to use bulk actions.'
      : !canChangeSelectedStatus
        ? 'All selected orders must support this status change.'
        : null;
  const courierDisabledReason = !canBookCourier
    ? 'You do not have permission to book couriers.'
    : selected.length === 0
      ? 'Select orders on this page to use bulk actions.'
      : bookableSelected < selected.length
        ? 'One or more selected orders are not eligible for courier booking.'
        : null;
  const disabledReasons = [...new Set(
    [statusDisabledReason, courierDisabledReason].filter((entry): entry is string => Boolean(entry)),
  )];

  return (
    <>
      {/*
        One toolbar for every bulk operation: selection actions, the courier
        sweeps, Bulk Print and Print All together, so nobody hunts between the
        page header and the selection bar. Rendered at every width — the
        selection surface no longer hides it on phones.
      */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between" data-order-bulk-toolbar>
        {hasSelectionUi ? (
          <div className="flex min-w-0 items-center gap-2.5">
            <input
              type="checkbox"
              id="orders-select-all"
              checked={allSelected}
              onChange={toggleAll}
              className="size-4 shrink-0 rounded border-input accent-primary"
              aria-label="Select every selectable order on this page"
            />
            <div className="min-w-0">
              <label htmlFor="orders-select-all" className="block cursor-pointer select-none text-sm font-medium text-foreground">
                {selected.length === 0 ? 'Select orders on this page' : `${selected.length} selected`}
              </label>
              <p className="mt-0.5 text-xs text-muted-foreground">Status filter: {activeStatusLabel}</p>
            </div>
          </div>
        ) : (
          <p className="min-w-0 text-xs text-muted-foreground">Status filter: {activeStatusLabel}</p>
        )}

        <div className="flex flex-wrap items-center gap-2 sm:justify-end">
          {hasSelectionUi && canChangeStatus ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={Boolean(statusDisabledReason)}
              title={statusDisabledReason ?? undefined}
              className="h-8 shrink-0 gap-1.5 whitespace-nowrap px-2.5 text-xs"
              onClick={() => {
                setResult(null);
                setStatusOpen(true);
              }}
            >
              <Send className="size-3.5" /> Change Status
            </Button>
          ) : null}
          {hasSelectionUi && canBookCourier ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={Boolean(courierDisabledReason) || booking}
              title={courierDisabledReason ?? undefined}
              className="h-8 shrink-0 gap-1.5 whitespace-nowrap px-2.5 text-xs"
              onClick={startCourierBooking}
            >
              {booking ? <Loader2 className="size-3.5 animate-spin" /> : <Truck className="size-3.5" />}
              Send to Courier <span className="tabular-nums">({bookableSelected})</span>
            </Button>
          ) : null}
          {sendAll}
          {confirmAll}
          {dispatchAll}
          {bulkPrint}
          {printAll}
          {selected.length > 0 ? (
            <Button type="button" size="sm" variant="ghost" className="h-8 px-2 text-xs" onClick={clearSelection}>
              Clear
            </Button>
          ) : null}
        </div>
      </div>
      {disabledReasons.length > 0 ? (
        <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
          {disabledReasons.map((entry) => (
            <li key={entry}>{entry}</li>
          ))}
        </ul>
      ) : null}

      {/* Compact action dialog on mobile (not full screen). */}
      <ResponsiveDialog mobileDefaultHeight={0.62}
        open={statusOpen}
        onOpenChange={(open) => {
          setStatusOpen(open);
          if (!open) {
            setTarget('');
            setOverride(false);
            setReason('');
            setPreview(null);
          }
        }}
        mobilePresentation="dialog"
        title="Change status"
        description={`${selected.length} ${selected.length === 1 ? 'order' : 'orders'} selected. Every order is validated first; blocked ones are left untouched.`}
        maxWidth="sm:max-w-2xl"
        footer={
          <>
            <Button type="button" variant="ghost" onClick={() => setStatusOpen(false)}>
              Cancel
            </Button>
            <Button
              type="button"
              loading={applying}
              disabled={!preview || preview.eligible.length === 0 || preview.blocked.length > 0 || (reasonRequired && reason.trim().length < 5) || (requiresRackOutConfirmation && !rackOutConfirmed)}
              onClick={apply}
            >
              Apply to {preview?.eligible.length ?? 0} eligible {preview?.eligible.length === 1 ? 'order' : 'orders'}
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          <div className="space-y-1">
            <label htmlFor="bulk-target" className="text-xs font-medium text-muted-foreground">
              Target status
            </label>
            <Select value={override ? '__override__' : target} onValueChange={chooseTarget}>
              <SelectTrigger id="bulk-target">
                <SelectValue placeholder="Choose a status" />
              </SelectTrigger>
              <SelectContent>
                {selectableTargets.map((status) => (
                  <SelectItem key={status} value={status}>
                    {ORDER_STATUS_LABELS[status]}
                  </SelectItem>
                ))}
                {selectableTargets.length === 0 ? (
                  <SelectItem value="__none__" disabled>
                    No permitted status is available for this selection
                  </SelectItem>
                ) : null}
                {canOverride ? <SelectItem value="__override__">Any status (administrator override)</SelectItem> : null}
              </SelectContent>
            </Select>
          </div>

          {override ? (
            <div className="space-y-1">
              <label htmlFor="bulk-override-target" className="text-xs font-medium text-muted-foreground">
                Override target
              </label>
              <Select value={target} onValueChange={chooseOverrideTarget}>
                <SelectTrigger id="bulk-override-target">
                  <SelectValue placeholder="Choose any status" />
                </SelectTrigger>
                <SelectContent>
                  {(Object.keys(ORDER_STATUS_LABELS) as OrderStatus[]).filter((status) => !BULK_WORKFLOW_ONLY_TARGETS.has(status) && !isManualOrderStatus(status) && status !== 'DISPATCHED').map((status) => (
                    <SelectItem key={status} value={status}>
                      {ORDER_STATUS_LABELS[status]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className="rounded-md border border-destructive/40 bg-destructive/5 p-2 text-xs text-destructive">
                This bypasses the workflow. Stock, courier and settlement records are not changed automatically.
              </p>
            </div>
          ) : null}

          <div className="space-y-1">
            <label htmlFor="bulk-reason" className="text-xs font-medium text-muted-foreground">
              Reason{' '}
              {reasonRequired ? (
                <span className="text-destructive">*</span>
              ) : (
                <span className="text-muted-foreground">(not needed for a normal status move)</span>
              )}
            </label>
            <Textarea
              id="bulk-reason"
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              rows={2}
              maxLength={500}
              placeholder={reasonRequired ? 'Required — stored on every updated order' : 'Optional note for the activity log'}
            />
          </div>

          {previewing ? (
            <p className="flex items-center gap-2 text-xs text-muted-foreground">
              <Loader2 className="size-3.5 animate-spin" /> Checking eligibility…
            </p>
          ) : null}

          {requiresRackOutConfirmation ? (
            <div role="alert" className="space-y-2 rounded-lg border border-warning/40 bg-warning/10 p-3 text-sm">
              <p className="font-semibold">Ready-to-dispatch orders create pending rack-out work.</p>
              <p className="text-xs text-muted-foreground">Dispatch moves Booked stock to Outgoing transit. It does not deduct rack quantities; remove those units later from Pending Rack Assign → Rack out.</p>
              <label className="flex min-h-10 cursor-pointer items-center gap-2 text-xs font-medium">
                <input
                  type="checkbox"
                  checked={rackOutConfirmed}
                  onChange={(event) => setRackOutConfirmed(event.target.checked)}
                  className="size-4 accent-primary"
                />
                I understand and want to dispatch these Ready-to-dispatch orders.
              </label>
            </div>
          ) : null}

          {preview ? (
            <div className="space-y-2 rounded-lg border p-2">
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <Badge variant="success">Eligible {preview.eligible.length}</Badge>
                <Badge variant={preview.blocked.length > 0 ? 'destructive' : 'muted'}>Blocked {preview.blocked.length}</Badge>
              </div>
              {preview.blocked.length > 0 ? (
                <>
                  <button
                    type="button"
                    className="flex items-center gap-1 text-xs text-muted-foreground underline"
                    onClick={() => setShowBlocked((value) => !value)}
                  >
                    <ChevronDown className={`size-3 transition-transform ${showBlocked ? 'rotate-180' : ''}`} /> Why{' '}
                    {preview.blocked.length} cannot change
                  </button>
                  {showBlocked ? (
                    <ul className="space-y-1 rounded-md bg-muted/40 p-2 text-xs">
                      {preview.blocked.map((entry) => (
                        <li key={entry.orderId} className="flex gap-1.5">
                          <AlertTriangle className="mt-0.5 size-3 shrink-0 text-warning" />
                          <span>{entry.reason}</span>
                        </li>
                      ))}
                    </ul>
                  ) : null}
                </>
              ) : null}
              <div className="rounded-md bg-muted/40 p-2 text-xs text-muted-foreground">
                {preview.unitsToReserve > 0 ? `${preview.unitsToReserve} units will be reserved. ` : ''}
                {preview.unitsToRelease > 0 ? `${preview.unitsToRelease} units will be released. ` : ''}
                {preview.unitsToDispatch > 0 ? `${preview.unitsToDispatch} units will move to Outgoing transit (dispatch). ` : ''}
                {preview.courierCalls > 0 ? `${preview.courierCalls} courier call(s) may be made. ` : ''}
                {preview.unitsToReserve + preview.unitsToRelease + preview.unitsToDispatch + preview.courierCalls === 0
                  ? 'No stock or courier consequences.'
                  : ''}
              </div>
            </div>
          ) : null}
        </div>
      </ResponsiveDialog>

      <ResponsiveDialog
        mobileDefaultHeight={0.74}
        open={bookingDialogOpen}
        onOpenChange={(open) => {
          if (!open && booking) return;
          setBookingDialogOpen(open);
          if (!open) {
            setBookingOrderIds([]);
            setConsignmentIds({});
          }
        }}
        title="Enter courier consignment IDs"
        description={`The demo courier is active. Enter a consignment ID for each of the ${bookingOrderIds.length} confirmed orders.`}
        maxWidth="sm:max-w-xl"
        footer={
          <>
            <Button type="button" variant="outline" onClick={() => setBookingDialogOpen(false)} disabled={booking}>
              Cancel
            </Button>
            <Button type="submit" form="bulk-demo-courier-form" loading={booking} disabled={!bookingIdsComplete || booking}>
              <Truck className="size-4" /> Send {bookingOrderIds.length} to Courier
            </Button>
          </>
        }
      >
        <form
          id="bulk-demo-courier-form"
          onSubmit={(event) => {
            event.preventDefault();
            void bookAll(bookingOrderIds, consignmentIds);
          }}
          className="py-2"
        >
          <DemoConsignmentIdFields
            orders={bookingOrders}
            values={consignmentIds}
            onValueChange={(orderId, value) => setConsignmentIds((current) => ({ ...current, [orderId]: value }))}
            disabled={booking}
          />
        </form>
      </ResponsiveDialog>

      {/* Result dialog: partial success is normal, so it is always explicit. */}
      <Dialog open={Boolean(result)} onOpenChange={(open) => !open && setResult(null)}>
        {/* @mobile-ok short dialog: a handful of controls, readable at phone width */}
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{result ? `${result.updated.length} updated, ${result.failed.length} failed` : 'Result'}</DialogTitle>
            <DialogDescription>
              {result?.failed.length === 0
                ? 'Every selected order was updated.'
                : 'Failed orders are unchanged — fix the cause and try again.'}
            </DialogDescription>
          </DialogHeader>
          {result && result.failed.length > 0 ? (
            <div className="space-y-2">
              <Button type="button" size="sm" variant="outline" onClick={() => setShowFailed((value) => !value)}>
                <ChevronDown className={`size-3.5 transition-transform ${showFailed ? 'rotate-180' : ''}`} /> Show {result.failed.length}{' '}
                failed
              </Button>
              {showFailed ? (
                <ul className="max-h-56 space-y-1 overflow-y-auto rounded-md border p-2 text-xs">
                  {result.failed.map((entry) => (
                    <li key={entry.orderId} className="flex gap-1.5">
                      <AlertTriangle className="mt-0.5 size-3 shrink-0 text-destructive" />
                      <span>
                        <span className="font-mono font-medium">{entry.code}</span> — {entry.reason}
                      </span>
                    </li>
                  ))}
                </ul>
              ) : null}
              <Button type="button" size="sm" variant="ghost" onClick={copyFailed}>
                <Copy className="size-3.5" /> Copy list
              </Button>
            </div>
          ) : null}
          <DialogFooter>
            <Button type="button" onClick={() => setResult(null)}>
              <Check className="size-4" /> Done
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <input type="hidden" name="bulk-selected" value={selected.join(',')} readOnly />
    </>
  );
}
