'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { Loader2, Truck } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ResponsiveDialog } from '@/components/shared/responsive-dialog';
import { bulkBookAllConfirmedAction } from '@/features/orders/server/actions';
import type { StatusWideResult } from '@/features/orders/application/commands/order-bulk';

/**
 * "Send all to courier" — the status-wide sweep.
 *
 * Books every Confirmed order without a parcel in the caller's store scope
 * through the provider's bulk-booking endpoint. The dialog sends no
 * candidate selection and no list filters: the server resolves scope,
 * chunks the queue to the provider's bulk limit, matches each result back
 * to its order by invoice, and reports per-order failures instead of
 * stopping at the first one. Orders that cannot be booked are left
 * untouched. The count shown is the server's independent status-wide total.
 */
export function SendAllToCourier({ count }: { count: number }) {
  const router = useRouter();
  const [open, setOpen] = React.useState(false);
  const [pending, setPending] = React.useState(false);
  const [result, setResult] = React.useState<StatusWideResult | null>(null);

  if (count === 0) return null;

  const run = async () => {
    setPending(true);
    const response = await bulkBookAllConfirmedAction({});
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
      <Button type="button" size="sm" variant="success" className="h-8 gap-1.5 px-2.5 text-xs" onClick={() => { setOpen(true); setResult(null); }}>
        <Truck className="size-3.5 sm:size-4" /> Send all to courier ({count})
      </Button>

      <ResponsiveDialog
        mobileDefaultHeight={0.65}
        open={open}
        onOpenChange={(next) => {
          if (pending) return;
          setOpen(next);
          if (!next) setResult(null);
        }}
        mobilePresentation="dialog"
        title={result ? 'Booking finished' : `Send ${count} confirmed order${count === 1 ? '' : 's'} to the courier?`}
        description={result ? undefined : 'Each order is booked with its default courier through the bulk-booking endpoint and moves to Ready to Dispatch. Orders that cannot be booked are left untouched and listed afterwards.'}
        maxWidth="max-w-xl"
        footer={
          result ? (
            <Button type="button" onClick={() => { setOpen(false); setResult(null); }}>Close</Button>
          ) : (
            <>
              <Button type="button" variant="outline" onClick={() => setOpen(false)} disabled={pending}>Cancel</Button>
              <Button type="button" onClick={() => void run()} loading={pending} disabled={pending}>
                {pending ? 'Booking…' : `Book ${count} order${count === 1 ? '' : 's'}`}
              </Button>
            </>
          )
        }
      >
        {result ? (
          <div className="space-y-3 text-sm">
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
            {result.skipped.length > 0 ? (
              <div className="space-y-1">
                <p className="font-medium text-muted-foreground">{result.skipped.length} skipped (status changed while running)</p>
                <ul className="max-h-32 space-y-1 overflow-y-auto rounded-md border p-2 text-xs">
                  {result.skipped.map((entry) => (
                    <li key={entry.orderId} className="flex gap-2">
                      <span className="shrink-0 font-mono">{entry.code}</span>
                      <span className="text-muted-foreground">{entry.reason}</span>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </div>
        ) : (
          <div className="space-y-3">
            <ul className="space-y-1.5 rounded-md border p-2.5 text-xs text-muted-foreground">
              <li>• Only orders already Confirmed and without a parcel are included — across all pages, regardless of the current search or other list filters.</li>
              <li>• Your store scope applies — nothing from another branch is touched.</li>
              <li>• Each parcel collects the amount still owed, after any advance.</li>
            </ul>
            {pending ? (
              <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
                <Loader2 className="size-3.5 animate-spin" /> Booking parcels with the courier — keep this open.
              </p>
            ) : null}
          </div>
        )}
      </ResponsiveDialog>
    </>
  );
}
