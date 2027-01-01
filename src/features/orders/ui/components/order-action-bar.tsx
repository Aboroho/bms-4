'use client';

import * as React from 'react';
import Link from 'next/link';
import { Ban, CheckCircle2, MoreHorizontal, NotebookPen, PackageCheck, Pencil, Printer, RotateCcw, Send, StickyNote, Tags, Trash2, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  BookConsignmentDialog,
  type CourierBookingDefaults,
  type CourierBookingOption,
} from '@/features/courier/ui/components/book-consignment-dialog';
import { OrderStatusActions } from './status-actions';
import { OrderDispatchDialog } from './order-dispatch-dialog';
import { OrderLifecycleDialog, orderLifecycleAvailability, type OrderLifecycleMode } from './order-lifecycle-actions';
import { OrderLabelDialog } from './order-label-manager';
import { ResolveAttentionDialog } from './resolve-attention-button';
import { CancelExchangeOrderDialog } from '@/features/returns/ui/components/cancel-exchange-order-button';
import { InvoicePrintDialog } from '@/features/pos/ui/components/invoice-print-button';
import { OrderNoteEditor } from './order-note-editor';
import type { OrderLabelDisplay } from './order-label-badges';
import type { OrderStatus } from '@prisma/client';

type ActionBarDialog = 'booking' | 'dispatch' | 'labels' | 'print' | 'attention' | 'cancel-exchange' | 'note-internal' | 'note-courier' | null;

/**
 * The single order-level action bar below the order header.
 *
 * Everything operational an order can do lives here and nowhere else: the
 * courier booking, the physical dispatch, the status workflow, and the
 * overflow menu of secondary operations. The dialogs are owned by this
 * persistent component and rendered as siblings of the dropdown — never inside
 * the menu content, which unmounts the moment it closes.
 *
 * Visibility here is presentation only. Every action runs through its existing
 * server action, which re-checks permissions, order state and store scope
 * (dispatch stays centralized in `dispatchOrderTx`); hiding a button is not
 * authorization.
 */
export function OrderActionBar({
  orderId,
  orderCode,
  status,
  version,
  isExchange,
  isCancelledExchange,
  booked,
  consignmentCancelled,
  hasLiveConsignment,
  canManageCourier,
  canDispatch,
  canChangeStatus,
  permittedStatusTargets,
  canOverride,
  bookingDefaults,
  providerOptions,
  showEditOrder,
  canPrintInvoice,
  courierLabelUnavailableReason,
  attentionNeeded,
  canResolveAttention,
  showLifecycleActions,
  canCancel,
  canRestore,
  canDelete,
  showCancelExchangeAction,
  canManageOrderLabels,
  orderLabels,
  canEditNotes,
  internalNote,
  courierNote,
  isInStore,
}: {
  orderId: string;
  orderCode: string;
  status: OrderStatus;
  version: number;
  isExchange: boolean;
  isCancelledExchange: boolean;
  /** A live or historical courier parcel already exists for this order. */
  booked: boolean;
  consignmentCancelled: boolean;
  /** A consignment exists, is not cancelled, and the courier dimension is live. */
  hasLiveConsignment: boolean;
  /** Holds `courier.booking.create`; the booking service re-checks the rest. */
  canManageCourier: boolean;
  /** Holds `orders.mark_dispatched` for this order's store (server-resolved). */
  canDispatch: boolean;
  canChangeStatus: boolean;
  /** Store-resolved statuses the user may move this order to (see status-actions). */
  permittedStatusTargets?: OrderStatus[];
  canOverride: boolean;
  bookingDefaults: CourierBookingDefaults;
  providerOptions: CourierBookingOption[];
  showEditOrder: boolean;
  canPrintInvoice: boolean;
  courierLabelUnavailableReason: string | null;
  attentionNeeded: boolean;
  canResolveAttention: boolean;
  /** The lifecycle actions gate (cancelled exchanges hide everything but admin delete). */
  showLifecycleActions: boolean;
  canCancel: boolean;
  canRestore: boolean;
  canDelete: boolean;
  showCancelExchangeAction: boolean;
  canManageOrderLabels: boolean;
  orderLabels: OrderLabelDisplay[];
  /** Same gate as order edits: orders.edit plus the after-dispatch restriction. */
  canEditNotes: boolean;
  internalNote: string | null;
  courierNote: string | null;
  /** Counter sales have no courier note. */
  isInStore: boolean;
}) {
  const [dialog, setDialog] = React.useState<ActionBarDialog>(null);
  const [lifecycleMode, setLifecycleMode] = React.useState<OrderLifecycleMode | null>(null);

  // Send to courier: a confirmed, not-yet-booked order with booking permission.
  const showSendToCourier = !isCancelledExchange && status === 'CONFIRMED' && canManageCourier && !booked;
  // Mark dispatched: Ready to dispatch or Packaged, a live courier consignment,
  // and `orders.mark_dispatched` for this order's store.
  const showMarkDispatched =
    !isCancelledExchange &&
    canDispatch &&
    (status === 'READY_TO_DISPATCH' || status === 'PACKAGED') &&
    hasLiveConsignment;
  // Change status: the existing workflow, never on a cancelled exchange.
  const showChangeStatus = !isCancelledExchange && canChangeStatus;

  const lifecycle = orderLifecycleAvailability({
    status,
    canCancel: showLifecycleActions && canCancel,
    canRestore: showLifecycleActions && canRestore,
    canDelete: showLifecycleActions && canDelete,
  });
  const showOrderLabel = canManageOrderLabels || orderLabels.length > 0;
  const showResolveAttention = attentionNeeded && !isCancelledExchange && canResolveAttention;
  const showEditInternalNote = canEditNotes;
  const showEditCourierNote = canEditNotes && !isInStore;
  const hasDestructiveItems = lifecycle.canCancelNow || lifecycle.canRestoreNow || lifecycle.canDeleteNow || showCancelExchangeAction;
  const hasOverflow =
    showOrderLabel || showEditOrder || showResolveAttention || showEditInternalNote || showEditCourierNote || hasDestructiveItems;

  const hasPrimaryActions = showSendToCourier || showMarkDispatched || showChangeStatus || canPrintInvoice;
  if (!hasPrimaryActions && !hasOverflow) return null;

  return (
    <section aria-label="Order actions" className="flex flex-wrap items-center gap-2 rounded-xl border bg-card px-3 py-2.5">
      {/* Primary actions stay visually distinct from the overflow menu: one
          filled/secondary control each, wrapping compactly on narrow screens. */}
      {showSendToCourier ? (
        <Button type="button" size="sm" onClick={() => setDialog('booking')}>
          <Send className="size-4" /> Send to courier
        </Button>
      ) : null}
      {showMarkDispatched ? (
        <Button type="button" size="sm" variant="secondary" onClick={() => setDialog('dispatch')}>
          <PackageCheck className="size-4" /> Mark dispatched
        </Button>
      ) : null}
      {canPrintInvoice ? (
        <Button type="button" size="sm" variant="outline" onClick={() => setDialog('print')}>
          <Printer className="size-4" /> Print invoice
        </Button>
      ) : null}
      {showChangeStatus ? (
        <OrderStatusActions
          orderId={orderId}
          currentStatus={status}
          version={version}
          canOverride={canOverride}
          canChangeStatus={canChangeStatus}
          permittedTargets={permittedStatusTargets}
          isExchange={isExchange}
          booked={booked}
          consignmentCancelled={consignmentCancelled}
          dispatchInMenu={!showMarkDispatched}
          triggerVariant="outline"
          triggerClassName="gap-2"
        />
      ) : null}

      {hasOverflow ? (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button type="button" size="icon" variant="outline" className="shrink-0" aria-label="More order actions">
              <MoreHorizontal className="size-4" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-64">
            <DropdownMenuLabel>Order actions</DropdownMenuLabel>
            {/* Label visibility is preserved for read-only viewers: the item
                appears whenever labels exist or the user may manage them. */}
            {showOrderLabel ? (
              <DropdownMenuItem onSelect={() => setDialog('labels')}>
                <Tags className="size-4" /> Order label
              </DropdownMenuItem>
            ) : null}
            {showEditOrder ? (
              <DropdownMenuItem asChild>
                <Link href={`/orders/${orderId}/edit`}>
                  <Pencil className="size-4" /> Edit order
                </Link>
              </DropdownMenuItem>
            ) : null}
            {showEditInternalNote ? (
              <DropdownMenuItem onSelect={() => setDialog('note-internal')}>
                <StickyNote className="size-4" /> Edit internal note
              </DropdownMenuItem>
            ) : null}
            {showEditCourierNote ? (
              <DropdownMenuItem onSelect={() => setDialog('note-courier')}>
                <NotebookPen className="size-4" /> Edit courier note
              </DropdownMenuItem>
            ) : null}
            {showResolveAttention ? (
              <DropdownMenuItem onSelect={() => setDialog('attention')}>
                <CheckCircle2 className="size-4" /> Resolve attention
              </DropdownMenuItem>
            ) : null}
            {hasDestructiveItems ? <DropdownMenuSeparator /> : null}
            {showCancelExchangeAction ? (
              <DropdownMenuItem variant="destructive" onSelect={() => setDialog('cancel-exchange')}>
                <X className="size-4" /> Cancel exchange
              </DropdownMenuItem>
            ) : null}
            {lifecycle.canCancelNow ? (
              <DropdownMenuItem variant="destructive" onSelect={() => setLifecycleMode('cancel')}>
                <Ban className="size-4" /> Cancel order
              </DropdownMenuItem>
            ) : null}
            {lifecycle.canRestoreNow ? (
              <DropdownMenuItem onSelect={() => setLifecycleMode('restore')}>
                <RotateCcw className="size-4" /> Reinstate order
              </DropdownMenuItem>
            ) : null}
            {lifecycle.canDeleteNow ? (
              <DropdownMenuItem variant="destructive" onSelect={() => setLifecycleMode('delete')}>
                <Trash2 className="size-4" /> Delete order
              </DropdownMenuItem>
            ) : null}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}

      {/*
        Every dialog below is controlled from this persistent bar. They are
        siblings of the dropdown on purpose: a dialog rendered inside the menu
        content would unmount as soon as the dropdown closes.
      */}
      <BookConsignmentDialog
        orderId={orderId}
        orderCode={orderCode}
        open={dialog === 'booking'}
        onOpenChange={(open) => { if (!open) setDialog(null); }}
        defaults={bookingDefaults}
        providerOptions={providerOptions}
      />
      <OrderDispatchDialog
        orderId={orderId}
        orderCode={orderCode}
        status={status}
        open={dialog === 'dispatch'}
        onOpenChange={(open) => { if (!open) setDialog(null); }}
      />
      <OrderLabelDialog
        orderId={orderId}
        orderCode={orderCode}
        labels={orderLabels}
        canManage={canManageOrderLabels}
        open={dialog === 'labels'}
        onOpenChange={(open) => { if (!open) setDialog(null); }}
      />
      <InvoicePrintDialog
        orderId={orderId}
        courierLabelUnavailableReason={courierLabelUnavailableReason}
        open={dialog === 'print'}
        onOpenChange={(open) => { if (!open) setDialog(null); }}
      />
      <ResolveAttentionDialog
        orderId={orderId}
        open={dialog === 'attention'}
        onOpenChange={(open) => { if (!open) setDialog(null); }}
      />
      <OrderLifecycleDialog
        orderId={orderId}
        code={orderCode}
        status={status}
        booked={booked}
        mode={lifecycleMode}
        onModeChange={setLifecycleMode}
      />
      <CancelExchangeOrderDialog
        exchangeOrderId={orderId}
        orderCode={orderCode}
        open={dialog === 'cancel-exchange'}
        onOpenChange={(open) => { if (!open) setDialog(null); }}
      />
      <OrderNoteEditor
        orderId={orderId}
        orderCode={orderCode}
        note="internal"
        initialValue={internalNote}
        version={version}
        open={dialog === 'note-internal'}
        onOpenChange={(open) => { if (!open) setDialog(null); }}
      />
      {showEditCourierNote ? (
        <OrderNoteEditor
          orderId={orderId}
          orderCode={orderCode}
          note="courier"
          initialValue={courierNote}
          version={version}
          open={dialog === 'note-courier'}
          onOpenChange={(open) => { if (!open) setDialog(null); }}
        />
      ) : null}
    </section>
  );
}
