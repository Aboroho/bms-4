'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { Loader2, Truck } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ResponsiveDialog } from '@/components/shared/responsive-dialog';
import { DemoConsignmentIdFields, type DemoCourierOrder } from '@/features/orders/ui/components//demo-consignment-id-fields';
import { bulkBookAllConfirmedAction, bulkCourierBookingCandidatesAction } from '@/features/orders/server/actions';
import type { BulkResult } from '@/features/orders/application/commands/order-bulk';

/**
 * "Send all to courier" — the sweep for the Confirmed filter.
 *
 * Confirming an order and booking its parcel are usually one thought, so when a
 * member of staff is looking at Confirmed orders they should be able to clear the
 * whole queue rather than ticking boxes. The count is stated before anything is
 * written, because this is the only action on the screen that touches every row.
 *
 * It is deliberately offered only on the Confirmed filter: on any other view the
 * button would silently act on rows that are not on screen.
 */
export function SendAllToCourier({
  count,
  filterQ,
  district,
  demoCourierActive,
}: {
  count: number;
  filterQ?: string;
  district?: string;
  demoCourierActive: boolean;
}) {
  const router = useRouter();
  const [open, setOpen] = React.useState(false);
  const [pending, setPending] = React.useState(false);
  const [loadingCandidates, setLoadingCandidates] = React.useState(false);
  const [candidateOrders, setCandidateOrders] = React.useState<DemoCourierOrder[]>([]);
  const [consignmentIds, setConsignmentIds] = React.useState<Record<string, string>>({});
  const [result, setResult] = React.useState<BulkResult | null>(null);
  const limit = Math.min(count, 200);
  const consignmentIdsComplete = candidateOrders.length > 0 && candidateOrders.every((order) => Boolean(consignmentIds[order.id]?.trim()));

  if (count === 0) return null;

  const loadCandidates = async () => {
    setLoadingCandidates(true);
    const response = await bulkCourierBookingCandidatesAction({ filterQ, district, limit });
    setLoadingCandidates(false);
    if (!response.ok) {
      toast.error(response.error);
      setOpen(false);
      return;
    }
    setCandidateOrders(response.data);
    setConsignmentIds(Object.fromEntries(response.data.map((order) => [order.id, ''])));
  };

  const openDialog = () => {
    setOpen(true);
    setResult(null);
    setCandidateOrders([]);
    setConsignmentIds({});
    if (demoCourierActive) void loadCandidates();
  };

  const run = async () => {
    if (demoCourierActive && !consignmentIdsComplete) {
      toast.error('Enter a courier consignment ID for every listed order.');
      return;
    }
    setPending(true);
    const response = await bulkBookAllConfirmedAction({
      filterQ,
      district,
      limit,
      ...(demoCourierActive
        ? {
            orderIds: candidateOrders.map((order) => order.id),
            consignmentIds,
          }
        : {}),
    });
    setPending(false);
    if (!response.ok) {
      toast.error(response.error);
      return;
    }
    setResult(response.data);
    if (response.data.updated.length > 0) {
      toast.success(`${response.data.updated.length} order${response.data.updated.length === 1 ? '' : 's'} sent to the courier.`);
      router.refresh();
    } else if (response.data.failed.length > 0) {
      toast.error('None of the confirmed orders could be booked. See the reasons.');
    }
  };

  return (
    <>
      <Button type="button" size="sm" variant="success" className="h-8 min-h-9 gap-1 px-2 text-[11px] sm:h-8 sm:min-h-0 sm:gap-1.5 sm:px-2.5 sm:text-xs" onClick={openDialog}>
        <Truck className="size-3.5 sm:size-4" /> Send all to courier ({count})
      </Button>

      <ResponsiveDialog
        mobileDefaultHeight={demoCourierActive ? 0.78 : 0.65}
        open={open}
        onOpenChange={(next) => {
          if (pending || loadingCandidates) return;
          setOpen(next);
          if (!next) {
            setResult(null);
            setCandidateOrders([]);
            setConsignmentIds({});
          }
        }}
        mobilePresentation="dialog"
        title={result
          ? 'Booking finished'
          : demoCourierActive
            ? `Send ${candidateOrders.length || count} confirmed order${(candidateOrders.length || count) === 1 ? '' : 's'} to the courier`
            : `Send ${count} confirmed order${count === 1 ? '' : 's'} to the courier?`}
        description={result
          ? undefined
          : demoCourierActive
            ? 'Enter the courier consignment ID for each listed order. Only confirmed orders without an existing parcel are included.'
            : 'Each order is booked with its default courier and moves to Ready to Dispatch. Orders that cannot be booked are left untouched and listed afterwards.'}
        maxWidth="max-w-xl"
        footer={
          result ? (
            <Button
              type="button"
              onClick={() => {
                setOpen(false);
                setResult(null);
              }}
            >
              Close
            </Button>
          ) : (
            <>
              <Button type="button" variant="outline" onClick={() => setOpen(false)} disabled={pending || loadingCandidates}>
                Cancel
              </Button>
              <Button
                type={demoCourierActive ? 'submit' : 'button'}
                form={demoCourierActive ? 'send-all-demo-courier-form' : undefined}
                onClick={demoCourierActive ? undefined : () => void run()}
                loading={pending || loadingCandidates}
                disabled={pending || loadingCandidates || (demoCourierActive && !consignmentIdsComplete)}
              >
                {pending ? 'Booking…' : `Book ${demoCourierActive ? candidateOrders.length : count} order${(demoCourierActive ? candidateOrders.length : count) === 1 ? '' : 's'}`}
              </Button>
            </>
          )
        }
      >
        {result ? (
          <div className="space-y-2 text-sm">
            <p className="flex items-center gap-2 font-medium text-success">{result.updated.length} booked</p>
            {result.failed.length > 0 ? (
              <div className="space-y-1">
                <p className="font-medium text-destructive">{result.failed.length} could not be booked</p>
                <ul className="max-h-48 space-y-1 overflow-y-auto rounded-md border p-2 text-xs">
                  {result.failed.map((entry) => (
                    <li key={entry.orderId} className="flex gap-2">
                      <span className="shrink-0 font-mono">{entry.code}</span>
                      <span className="text-muted-foreground">{entry.reason}</span>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </div>
        ) : demoCourierActive ? (
          <div className="space-y-3">
            <ul className="space-y-1 rounded-md border p-2.5 text-xs text-muted-foreground">
              <li>• Only Confirmed orders without a parcel are listed.</li>
              <li>• Successful bookings move orders to Ready to Dispatch and collect the amount still owed.</li>
              <li>• Your store scope and current filters apply.</li>
            </ul>
            {count > 200 ? (
              <p className="text-xs text-warning-foreground">This action is limited to the first 200 eligible orders.</p>
            ) : null}
            {loadingCandidates ? (
              <p className="flex items-center gap-2 py-4 text-sm text-muted-foreground">
                <Loader2 className="size-4 animate-spin" /> Loading eligible orders…
              </p>
            ) : candidateOrders.length > 0 ? (
              <form
                id="send-all-demo-courier-form"
                onSubmit={(event) => {
                  event.preventDefault();
                  void run();
                }}
              >
                <DemoConsignmentIdFields
                  orders={candidateOrders}
                  values={consignmentIds}
                  onValueChange={(orderId, value) => setConsignmentIds((current) => ({ ...current, [orderId]: value }))}
                  disabled={pending}
                />
              </form>
            ) : (
              <p className="rounded-md border p-3 text-sm text-muted-foreground">No confirmed orders without a parcel are currently eligible.</p>
            )}
          </div>
        ) : (
          <ul className="space-y-1.5 rounded-md border p-2.5 text-xs text-muted-foreground">
            <li>• Only orders already Confirmed and without a parcel are included.</li>
            <li>• Your store scope and the current filters apply — nothing from another branch is touched.</li>
            <li>• Each parcel collects the amount still owed, after any advance.</li>
          </ul>
        )}
        {pending ? (
          <p className="mt-2 flex items-center gap-1.5 text-xs text-muted-foreground">
            <Loader2 className="size-3.5 animate-spin" /> Booking parcels one at a time — keep this open.
          </p>
        ) : null}
      </ResponsiveDialog>
    </>
  );
}
