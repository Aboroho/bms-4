'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { AlertTriangle, CheckCheck, Loader2, PackageCheck } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ResponsiveDialog } from '@/components/shared/responsive-dialog';
import {
  bulkMarkAllConfirmedAction,
  bulkMarkAllDispatchedAction,
  previewStatusSweepAction,
} from '@/features/orders/server/actions';
import type { BulkResult, StatusSweepPreview } from '@/features/orders/application/commands/order-bulk';

/**
 * Filter-wide status sweeps: "Mark all as confirmed" (Pending filter) and
 * "Mark all as dispatched" (Packaged filter), siblings of Send all to courier.
 *
 * The dialog never trusts the page count: opening it loads a server preview
 * that rebuilds the eligible set from the caller's stores and the accepted
 * filters (search, district), validates every order, and reports the exact
 * affected count plus any blockers. While any order is blocked the sweep is
 * refused as a whole — the same all-or-nothing rule as selection bulk actions.
 */
function StatusSweepButton({
  count,
  filterQ,
  district,
  from,
  target,
  buttonLabel,
  applyLabel,
  intro,
  icon,
}: {
  count: number;
  filterQ?: string;
  district?: string;
  from: 'PENDING' | 'PACKAGED';
  target: 'CONFIRMED' | 'DISPATCHED';
  buttonLabel: string;
  applyLabel: (n: number) => string;
  intro: string;
  icon: React.ReactNode;
}) {
  const router = useRouter();
  const [open, setOpen] = React.useState(false);
  const [preview, setPreview] = React.useState<StatusSweepPreview | null>(null);
  const [previewing, setPreviewing] = React.useState(false);
  const [applying, setApplying] = React.useState(false);
  const [result, setResult] = React.useState<BulkResult | null>(null);
  const limit = Math.min(Math.max(count, 1), 200);

  if (count === 0) return null;

  const openDialog = () => {
    setOpen(true);
    setResult(null);
    setPreview(null);
    setPreviewing(true);
    void (async () => {
      const response = await previewStatusSweepAction({ from, target, filterQ, district, limit });
      setPreviewing(false);
      if (!response.ok) {
        toast.error(response.error);
        setOpen(false);
        return;
      }
      setPreview(response.data);
    })();
  };

  const run = async () => {
    setApplying(true);
    const response = await (target === 'CONFIRMED'
      ? bulkMarkAllConfirmedAction({ filterQ, district, limit })
      : bulkMarkAllDispatchedAction({ filterQ, district, limit }));
    setApplying(false);
    if (!response.ok) {
      toast.error(response.error);
      return;
    }
    setResult(response.data);
    if (response.data.updated.length > 0) router.refresh();
  };

  const blocked = (preview?.blockedCount ?? 0) > 0;
  const eligible = preview?.eligibleCount ?? 0;

  return (
    <>
      <Button type="button" size="sm" variant="success" className="h-8 gap-1.5 px-2.5 text-xs" onClick={openDialog}>
        {icon} {buttonLabel} <span className="tabular-nums">({count})</span>
      </Button>

      <ResponsiveDialog
        mobileDefaultHeight={0.62}
        open={open}
        onOpenChange={(next) => {
          if (previewing || applying) return;
          setOpen(next);
          if (!next) {
            setResult(null);
            setPreview(null);
          }
        }}
        mobilePresentation="dialog"
        title={result ? 'Sweep finished' : buttonLabel}
        description={result ? undefined : intro}
        maxWidth="max-w-xl"
        footer={
          result ? (
            <Button type="button" onClick={() => { setOpen(false); setResult(null); }}>Close</Button>
          ) : (
            <>
              <Button type="button" variant="outline" onClick={() => setOpen(false)} disabled={previewing || applying}>
                Cancel
              </Button>
              <Button
                type="button"
                onClick={() => void run()}
                loading={applying}
                disabled={previewing || applying || !preview || preview.total === 0 || blocked}
              >
                {applying ? 'Working…' : applyLabel(eligible)}
              </Button>
            </>
          )
        }
      >
        {result ? (
          <div className="space-y-2 text-sm">
            <p className="flex items-center gap-2 font-medium text-success">{result.updated.length} updated</p>
            {result.failed.length > 0 ? (
              <div className="space-y-1">
                <p className="font-medium text-destructive">{result.failed.length} could not be updated</p>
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
        ) : previewing || !preview ? (
          <p className="flex items-center gap-2 py-4 text-sm text-muted-foreground">
            <Loader2 className="size-4 animate-spin" /> Checking eligibility…
          </p>
        ) : preview.total === 0 ? (
          <p className="rounded-md border p-3 text-sm text-muted-foreground">No orders currently match this sweep.</p>
        ) : (
          <div className="space-y-3">
            <ul className="space-y-1.5 rounded-md border p-2.5 text-xs text-muted-foreground">
              <li>• Your store scope and the current filters apply — nothing from another branch is touched.</li>
              <li>• Every order is validated first. If any order cannot be changed, none of them are.</li>
              {count > 200 ? <li>• Limited to the first 200 matching orders (oldest first).</li> : null}
            </ul>
            <p className="text-sm text-foreground">
              <span className="font-semibold tabular-nums">{eligible}</span> of <span className="tabular-nums">{preview.total}</span>{' '}
              {preview.total === 1 ? 'order' : 'orders'} will be updated.
            </p>
            {blocked ? (
              <div className="space-y-1.5 rounded-lg border border-warning/40 bg-warning/10 p-2.5">
                <p className="flex items-center gap-1.5 text-sm font-medium text-warning-foreground">
                  <AlertTriangle className="size-4 shrink-0" aria-hidden="true" />
                  {preview.blockedCount} of {preview.total} cannot be updated — nothing will be changed.
                </p>
                <ul className="space-y-1 text-xs text-muted-foreground">
                  {preview.blocked.map((entry) => (
                    <li key={entry.code}><span className="font-mono font-medium text-foreground">{entry.code}</span> — {entry.reason}</li>
                  ))}
                  {preview.blockedCount > preview.blocked.length ? (
                    <li>… and {preview.blockedCount - preview.blocked.length} more.</li>
                  ) : null}
                </ul>
              </div>
            ) : null}
          </div>
        )}
      </ResponsiveDialog>
    </>
  );
}

/** Pending-filter sweep: confirm every in-scope Pending order as one validated set. */
export function MarkAllConfirmed({ count, filterQ, district }: { count: number; filterQ?: string; district?: string }) {
  return (
    <StatusSweepButton
      count={count}
      filterQ={filterQ}
      district={district}
      from="PENDING"
      target="CONFIRMED"
      buttonLabel="Mark all as confirmed"
      applyLabel={(n) => `Confirm ${n} order${n === 1 ? '' : 's'}`}
      intro="Every Pending order in scope is confirmed through the normal stock-checked workflow."
      icon={<CheckCheck className="size-3.5 sm:size-4" />}
    />
  );
}

/** Packaged-filter sweep: dispatch every in-scope Packaged order (no second rack-out). */
export function MarkAllDispatched({ count, filterQ, district }: { count: number; filterQ?: string; district?: string }) {
  return (
    <StatusSweepButton
      count={count}
      filterQ={filterQ}
      district={district}
      from="PACKAGED"
      target="DISPATCHED"
      buttonLabel="Mark all as dispatched"
      applyLabel={(n) => `Dispatch ${n} order${n === 1 ? '' : 's'}`}
      intro="Packaged orders already left their racks at Ready Parcel confirmation, so dispatching them here moves no rack stock again."
      icon={<PackageCheck className="size-3.5 sm:size-4" />}
    />
  );
}
