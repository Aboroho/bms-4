'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { CheckCheck, Loader2, PackageCheck } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ResponsiveDialog } from '@/components/shared/responsive-dialog';
import {
  bulkMarkAllConfirmedAction,
  bulkMarkAllDispatchedAction,
} from '@/features/orders/server/actions';
import type { StatusWideResult } from '@/features/orders/application/commands/order-bulk';

/**
 * Status-wide sweeps: "Mark all as confirmed" (every Pending order in the
 * caller's store scope) and "Mark all as dispatched" (every
 * Ready-to-dispatch and Packaged order in scope).
 *
 * The counts come from the server's independent status-wide totals, and the
 * dialogs send no candidate selection at all: the server re-resolves store
 * scope, re-validates every order through the existing transition workflow,
 * and processes them sequentially — orders that cannot move are reported in
 * the result instead of blocking or silently dropping the rest. Page,
 * selection and list filters never narrow the set.
 */
function StatusSweepButton({
  count,
  target,
  buttonLabel,
  applyLabel,
  intro,
  bullets,
  icon,
}: {
  count: number;
  target: 'CONFIRMED' | 'DISPATCHED';
  buttonLabel: string;
  applyLabel: (n: number) => string;
  intro: string;
  bullets: string[];
  icon: React.ReactNode;
}) {
  const router = useRouter();
  const [open, setOpen] = React.useState(false);
  const [applying, setApplying] = React.useState(false);
  const [result, setResult] = React.useState<StatusWideResult | null>(null);

  if (count === 0) return null;

  const run = async () => {
    setApplying(true);
    const response = await (target === 'CONFIRMED'
      ? bulkMarkAllConfirmedAction({})
      : bulkMarkAllDispatchedAction({}));
    setApplying(false);
    if (!response.ok) {
      toast.error(response.error);
      return;
    }
    setResult(response.data);
    if (response.data.updated.length > 0) {
      toast.success(
        `${response.data.updated.length} order${response.data.updated.length === 1 ? '' : 's'} ${target === 'CONFIRMED' ? 'confirmed' : 'dispatched'}.`,
      );
      router.refresh();
    }
  };

  return (
    <>
      <Button type="button" size="sm" variant="success" className="h-8 gap-1.5 px-2.5 text-xs" onClick={() => { setResult(null); setOpen(true); }}>
        {icon} {buttonLabel} <span className="tabular-nums">({count})</span>
      </Button>

      <ResponsiveDialog
        mobileDefaultHeight={0.62}
        open={open}
        onOpenChange={(next) => {
          if (applying) return;
          setOpen(next);
          if (!next) setResult(null);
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
              <Button type="button" variant="outline" onClick={() => setOpen(false)} disabled={applying}>
                Cancel
              </Button>
              <Button type="button" onClick={() => void run()} loading={applying} disabled={applying}>
                {applying ? 'Working…' : applyLabel(count)}
              </Button>
            </>
          )
        }
      >
        {result ? (
          <div className="space-y-3 text-sm">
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
            <p className="text-sm text-foreground">
              <span className="font-semibold tabular-nums">{count}</span> order{count === 1 ? '' : 's'} in your store scope will be processed.
            </p>
            <ul className="space-y-1.5 rounded-md border p-2.5 text-xs text-muted-foreground">
              {bullets.map((bullet) => (
                <li key={bullet}>• {bullet}</li>
              ))}
              <li>• Orders that cannot be changed are left untouched and listed afterwards — the rest still go ahead.</li>
            </ul>
            {applying ? (
              <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
                <Loader2 className="size-3.5 animate-spin" /> Processing one order at a time — keep this open.
              </p>
            ) : null}
          </div>
        )}
      </ResponsiveDialog>
    </>
  );
}

/** Status-wide sweep: confirm every in-scope Pending order through the normal stock-checked workflow. */
export function MarkAllConfirmed({ count }: { count: number }) {
  return (
    <StatusSweepButton
      count={count}
      target="CONFIRMED"
      buttonLabel="Mark all as confirmed"
      applyLabel={(n) => `Confirm ${n} order${n === 1 ? '' : 's'}`}
      intro="Every Pending order in your store scope is confirmed through the normal stock-checked workflow."
      bullets={[
        'Applies to all Pending orders in your stores — not just this page, and regardless of the current search or other list filters.',
      ]}
      icon={<CheckCheck className="size-3.5 sm:size-4" />}
    />
  );
}

/** Status-wide sweep: dispatch every in-scope Ready-to-dispatch and Packaged order. */
export function MarkAllDispatched({ count }: { count: number }) {
  return (
    <StatusSweepButton
      count={count}
      target="DISPATCHED"
      buttonLabel="Mark all as dispatched"
      applyLabel={(n) => `Dispatch ${n} order${n === 1 ? '' : 's'}`}
      intro="Ready-to-dispatch orders follow the normal dispatch and rack-out behaviour. Packaged orders already left their racks at Ready Parcel confirmation, so dispatching them here moves no rack stock again."
      bullets={[
        'Applies to all Ready-to-dispatch and Packaged orders in your stores — not just this page, and regardless of the current search or other list filters.',
      ]}
      icon={<PackageCheck className="size-3.5 sm:size-4" />}
    />
  );
}
