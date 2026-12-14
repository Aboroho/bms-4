'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { AlertTriangle, Check, Loader2, Send, Truck } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Textarea } from '@/components/ui/textarea';
import { ResponsiveDialog } from '@/components/shared/responsive-dialog';
import { orderActionAction } from '@/features/orders/actions';
import { bookConsignmentAction } from '@/features/courier/actions';
import { ORDER_ACTIONS } from '@/features/orders/line-policy';

/**
 * Bulk order bar.
 *
 * Batch operations run the same policy as single-order actions: every order is
 * asked to move its lines to a target status, and the service decides what is
 * eligible. Nothing here writes a status directly, so an order that cannot move
 * is reported as blocked and the rest still proceed.
 */
type BulkOutcome = { orderId: string; label: string; ok: boolean; message?: string };

const BATCH_ACTIONS = ORDER_ACTIONS.filter((action) =>
  ['confirm', 'preorder', 'hold', 'cancel', 'dispatch'].includes(action.key),
);

export function OrderBulkBar({
  orderIds,
  currentStatuses,
  canBookCourier,
  canChangeStatus,
}: {
  orderIds: string[];
  /** Derived status per order, used only to pre-filter what is plausible. */
  currentStatuses: Record<string, string>;
  canBookCourier: boolean;
  canChangeStatus: boolean;
}) {
  const router = useRouter();
  const [selected, setSelected] = React.useState<string[]>([]);
  const [actionOpen, setActionOpen] = React.useState(false);
  const [bookingOpen, setBookingOpen] = React.useState(false);
  const [target, setTarget] = React.useState<string>('confirm');
  const [reason, setReason] = React.useState('');
  const [running, setRunning] = React.useState(false);
  const [outcomes, setOutcomes] = React.useState<BulkOutcome[] | null>(null);

  const formId = 'orders-bulk';
  const idSignature = orderIds.join('|');

  // Selection is owned by the DOM checkboxes so the table stays server-rendered.
  React.useEffect(() => {
    const sync = () => {
      const boxes = document.querySelectorAll<HTMLInputElement>(`input[data-bulk-form="${formId}"]`);
      setSelected(
        Array.from(boxes)
          .filter((box) => box.checked)
          .map((box) => box.value),
      );
    };
    const boxes = document.querySelectorAll<HTMLInputElement>(`input[data-bulk-form="${formId}"]`);
    boxes.forEach((box) => box.addEventListener('change', sync));
    sync();
    return () => boxes.forEach((box) => box.removeEventListener('change', sync));
  }, [idSignature]);

  const allSelected = orderIds.length > 0 && selected.length === orderIds.length;
  const toggleAll = () => {
    const boxes = document.querySelectorAll<HTMLInputElement>(`input[data-bulk-form="${formId}"]`);
    boxes.forEach((box) => {
      box.checked = !allSelected;
    });
    setSelected(allSelected ? [] : orderIds);
  };

  const clearSelection = () => {
    document.querySelectorAll<HTMLInputElement>(`input[data-bulk-form="${formId}"]`).forEach((box) => {
      box.checked = false;
    });
    setSelected([]);
    setOutcomes(null);
  };

  /**
   * Only orders that are still pre-dispatch can be booked, and only once. The
   * list is filtered here so the button is honest before the work starts.
   */
  const bookableSelected = selected.filter((id) => currentStatuses[id] === 'READY_TO_DISPATCH');

  const runBatchAction = () => {
    setRunning(true);
    setOutcomes(null);
    void (async () => {
      const results: BulkOutcome[] = [];
      for (const orderId of selected) {
        // Sequential on purpose: each order locks its own rows, and a failure
        // must not roll back the orders that already moved.
        const response = await orderActionAction({
          orderId,
          action: target as 'confirm',
          reason: reason.trim() || undefined,
        });
        results.push({
          orderId,
          label: BATCH_ACTIONS.find((action) => action.key === target)?.label ?? target,
          ok: response.ok,
          message: response.ok ? response.data.orderStatus : response.error,
        });
      }
      setRunning(false);
      setOutcomes(results);
      const succeeded = results.filter((entry) => entry.ok).length;
      if (succeeded > 0) {
        toast.success(`${succeeded} of ${results.length} orders updated`);
        router.refresh();
      }
      if (succeeded === 0) toast.error('None of the selected orders could be updated');
    })();
  };

  const runBatchBooking = () => {
    setRunning(true);
    setOutcomes(null);
    void (async () => {
      const results: BulkOutcome[] = [];
      for (const orderId of bookableSelected) {
        const response = await bookConsignmentAction({ orderId });
        results.push({
          orderId,
          label: 'Courier booking',
          ok: response.ok,
          message: response.ok ? (response.data.trackingCode ?? 'Booked') : response.error,
        });
      }
      setRunning(false);
      setOutcomes(results);
      const succeeded = results.filter((entry) => entry.ok).length;
      if (succeeded > 0) {
        toast.success(`${succeeded} of ${results.length} consignments booked`);
        router.refresh();
      }
      if (succeeded === 0) toast.error('No consignment could be booked');
    })();
  };

  if (orderIds.length === 0) return null;

  return (
    <>
      <div className="flex flex-wrap items-center gap-2 rounded-lg border bg-muted/30 px-3 py-2">
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={allSelected} onChange={toggleAll} aria-label="Select all orders" />
          <span className="text-muted-foreground">{selected.length > 0 ? `${selected.length} selected` : 'Select all'}</span>
        </label>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          {canChangeStatus ? (
            <Button size="sm" variant="outline" disabled={selected.length === 0} onClick={() => setActionOpen(true)}>
              <Check className="size-4" /> Change status
            </Button>
          ) : null}
          {canBookCourier ? (
            <Button
              size="sm"
              disabled={bookableSelected.length === 0}
              onClick={() => setBookingOpen(true)}
              title={bookableSelected.length === 0 ? 'Only delivered-to-courier orders can be booked' : undefined}
            >
              <Truck className="size-4" /> Book {bookableSelected.length > 0 ? `(${bookableSelected.length})` : ''}
            </Button>
          ) : null}
          {selected.length > 0 ? (
            <Button size="sm" variant="ghost" onClick={clearSelection}>
              Clear
            </Button>
          ) : null}
        </div>
      </div>

      <ResponsiveDialog
        open={actionOpen}
        onOpenChange={setActionOpen}
        title="Change status"
        description="Each order moves its own lines. Orders that cannot take this step are reported, and the rest still update."
        footer={
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => setActionOpen(false)} disabled={running}>
              Close
            </Button>
            <Button onClick={runBatchAction} disabled={running || selected.length === 0}>
              {running ? <Loader2 className="size-4 animate-spin" /> : <Check className="size-4" />} Apply to {selected.length}
            </Button>
          </div>
        }
      >
        <div className="space-y-4">
          <div className="space-y-2">
            <span className="text-sm font-medium">Action</span>
            <div className="flex flex-wrap gap-2">
              {BATCH_ACTIONS.map((action) => (
                <button
                  key={action.key}
                  type="button"
                  onClick={() => setTarget(action.key)}
                  className={`rounded-md border px-3 py-1.5 text-sm ${
                    target === action.key ? 'border-primary bg-primary/10 font-medium' : 'bg-background'
                  }`}
                >
                  {action.label}
                </button>
              ))}
            </div>
          </div>
          <div className="space-y-1.5">
            <label htmlFor="bulk-reason" className="text-sm font-medium">
              Reason
            </label>
            <Textarea
              id="bulk-reason"
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              placeholder="Optional, recorded on every order"
              rows={2}
            />
          </div>
          {target === 'cancel' ? (
            <p className="flex gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 p-2 text-xs">
              <AlertTriangle className="size-4 shrink-0 text-amber-600" />
              Cancelling keeps any active courier booking: the parcel is already with the courier.
            </p>
          ) : null}
          {outcomes ? <BulkOutcomeList outcomes={outcomes} /> : null}
        </div>
      </ResponsiveDialog>

      <ResponsiveDialog
        open={bookingOpen}
        onOpenChange={setBookingOpen}
        title="Book with courier"
        description={`${bookableSelected.length} order${bookableSelected.length === 1 ? '' : 's'} will be sent to Steadfast. A successful booking moves the lines to Dispatched.`}
        footer={
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => setBookingOpen(false)} disabled={running}>
              Close
            </Button>
            <Button onClick={runBatchBooking} disabled={running || bookableSelected.length === 0}>
              {running ? <Loader2 className="size-4 animate-spin" /> : <Send className="size-4" />} Book
            </Button>
          </div>
        }
      >
        <div className="space-y-3">
          <p className="text-sm text-muted-foreground">
            Bookings are sent one at a time. Orders the courier rejects keep their current status and are listed below.
          </p>
          {outcomes ? <BulkOutcomeList outcomes={outcomes} /> : null}
        </div>
      </ResponsiveDialog>
    </>
  );
}

function BulkOutcomeList({ outcomes }: { outcomes: BulkOutcome[] }) {
  const failed = outcomes.filter((entry) => !entry.ok);
  const succeeded = outcomes.filter((entry) => entry.ok);
  return (
    <div className="space-y-2 rounded-md border p-3 text-sm">
      <div className="flex items-center gap-2">
        <Badge variant={failed.length === 0 ? 'success' : 'warning'}>
          {succeeded.length} updated
        </Badge>
        {failed.length > 0 ? <Badge variant="destructive">{failed.length} blocked</Badge> : null}
      </div>
      <ul className="max-h-48 space-y-1 overflow-y-auto text-xs">
        {outcomes.map((entry) => (
          <li key={entry.orderId} className="flex items-start justify-between gap-2">
            <span className={entry.ok ? 'text-muted-foreground' : 'text-destructive'}>{entry.message ?? entry.label}</span>
            <span className="shrink-0 font-mono text-[10px] text-muted-foreground">{entry.orderId.slice(-6)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
