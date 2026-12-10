'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { AlertTriangle, CheckCircle2, CloudDownload, Loader2, RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { importCourierPaymentAction, syncCourierPaymentsAction, verifyCourierPaymentAction } from '@/features/payments/actions';

type Provider = { id: string; name: string; supportsPayments: boolean };

/**
 * Sync Payments (spec 12.2).
 *
 * The progress dialog is not decoration: a sync walks several payments and can
 * take a while, so the user sees that work is happening rather than a frozen
 * button. The result reports four counts, and failures expand to their reasons.
 */
export function SyncPaymentsDialog({ providers }: { providers: Provider[] }) {
  const router = useRouter();
  const [open, setOpen] = React.useState(false);
  const [provider, setProvider] = React.useState(providers.find((entry) => entry.supportsPayments)?.id ?? providers[0]?.id ?? '');
  const [running, setRunning] = React.useState(false);
  const [result, setResult] = React.useState<{
    newCount: number;
    updatedCount: number;
    unmatchedCount: number;
    failed: Array<{ reference: string; reason: string }>;
  } | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [showFailures, setShowFailures] = React.useState(false);

  const selected = providers.find((entry) => entry.id === provider);
  const canSync = Boolean(selected?.supportsPayments);

  const run = async () => {
    setRunning(true);
    setResult(null);
    setError(null);
    const response = await syncCourierPaymentsAction({ provider });
    setRunning(false);
    if (!response.ok) {
      // A courier outage imports nothing: say so instead of showing zeroes.
      setError(response.error);
      return;
    }
    setResult(response.data);
    router.refresh();
  };

  const close = () => {
    if (running) return;
    setOpen(false);
    setResult(null);
    setError(null);
    setShowFailures(false);
  };

  return (
    <>
      <Button size="sm" variant="outline" onClick={() => setOpen(true)} disabled={providers.length === 0}>
        <CloudDownload className="size-4" /> Sync Payments
      </Button>

      <Dialog open={open} onOpenChange={(next) => (next ? setOpen(true) : close())}>
        {/* @mobile-ok short dialog: a handful of controls, readable at phone width */}
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Sync courier payments</DialogTitle>
            <DialogDescription>
              Fetches the payment batches this courier reports. Batches already imported are updated, never duplicated.
            </DialogDescription>
          </DialogHeader>

          {!result && !error ? (
            <div className="space-y-2">
              <label htmlFor="sync-provider" className="text-xs font-medium">
                Courier
              </label>
              <Select value={provider} onValueChange={setProvider} disabled={running}>
                <SelectTrigger id="sync-provider">
                  <SelectValue placeholder="Choose a courier" />
                </SelectTrigger>
                <SelectContent>
                  {providers.map((entry) => (
                    <SelectItem key={entry.id} value={entry.id}>
                      {entry.name}
                      {entry.supportsPayments ? '' : ' · no payment API'}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {!canSync ? (
                <p className="rounded-md border border-warning/40 bg-warning/10 p-2 text-xs">
                  This courier does not expose a payment API. Record its payments with Add Payment instead.
                </p>
              ) : null}
            </div>
          ) : null}

          {running ? (
            <p className="flex items-center gap-2 rounded-md border bg-muted/40 p-3 text-sm">
              <Loader2 className="size-4 animate-spin" /> Asking {selected?.name ?? 'the courier'} for its payments…
            </p>
          ) : null}

          {error ? (
            <div className="space-y-1 rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive">
              <p className="flex items-center gap-2 font-medium">
                <AlertTriangle className="size-4" /> Sync failed
              </p>
              <p className="text-xs">{error}</p>
              <p className="text-xs">Nothing was imported.</p>
            </div>
          ) : null}

          {result ? (
            <div className="space-y-2">
              <p className="flex items-center gap-2 text-sm font-medium text-success">
                <CheckCircle2 className="size-4" /> Sync finished
              </p>
              {/* Three counters fit a phone: each is a short label over a number. */}
              <div className="grid grid-cols-3 gap-2 text-center"> {/* @mobile-ok */}
                {[
                  ['New', result.newCount],
                  ['Updated', result.updatedCount],
                  ['Unmatched', result.unmatchedCount],
                ].map(([label, count]) => (
                  <div key={String(label)} className="rounded-md border p-2">
                    <p className="text-xs text-muted-foreground">{label}</p>
                    <p className="text-lg font-semibold tabular-nums">{count}</p>
                  </div>
                ))}
              </div>
              <button
                type="button"
                onClick={() => setShowFailures((current) => !current)}
                disabled={result.failed.length === 0}
                className="flex w-full items-center justify-between rounded-md border p-2 text-xs disabled:opacity-60"
              >
                <span className={result.failed.length > 0 ? 'font-medium text-destructive' : 'text-muted-foreground'}>
                  Failed: {result.failed.length}
                </span>
                {result.failed.length > 0 ? <span className="underline">{showFailures ? 'Hide' : 'Show reasons'}</span> : null}
              </button>
              {showFailures ? (
                <ul className="max-h-40 space-y-1 overflow-y-auto rounded-md border p-2 text-xs">
                  {result.failed.map((entry) => (
                    <li key={entry.reference} className="flex flex-col">
                      <span className="font-mono font-medium">{entry.reference}</span>
                      <span className="text-muted-foreground">{entry.reason}</span>
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
          ) : null}

          <DialogFooter>
            <Button variant="outline" onClick={close} disabled={running}>
              {result || error ? 'Close' : 'Cancel'}
            </Button>
            {!result ? (
              <Button onClick={run} loading={running} disabled={running || !canSync}>
                {running ? null : <RefreshCw className="size-4" />} Sync now
              </Button>
            ) : null}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

/**
 * Add Payment (spec 12.3).
 *
 * On save the system tries to retrieve the payment from the courier. If that
 * fails the payment is still recorded — as Pending/Unverified, with a warning
 * that it can be verified later — because a courier outage must not stop staff
 * recording what they already know.
 */
export function AddPaymentDialog({ providers }: { providers: Provider[] }) {
  const router = useRouter();
  const [open, setOpen] = React.useState(false);
  const [provider, setProvider] = React.useState(providers.find((entry) => entry.supportsPayments)?.id ?? providers[0]?.id ?? '');
  const [paymentId, setPaymentId] = React.useState('');
  const [pending, setPending] = React.useState(false);
  const [outcome, setOutcome] = React.useState<{ verified: boolean; message: string } | null>(null);
  const single = providers.length === 1;

  const save = async () => {
    setPending(true);
    const response = await importCourierPaymentAction({ provider, paymentId: paymentId.trim() });
    setPending(false);
    if (!response.ok) {
      toast.error(response.error);
      return;
    }
    setOutcome(response.data);
    router.refresh();
  };

  const close = () => {
    setOpen(false);
    setPaymentId('');
    setOutcome(null);
  };

  return (
    <>
      <Button size="sm" onClick={() => setOpen(true)} disabled={providers.length === 0}>
        Add Payment
      </Button>

      <Dialog open={open} onOpenChange={(next) => (next ? setOpen(true) : close())}>
        {/* @mobile-ok short dialog: a handful of controls, readable at phone width */}
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Add payment</DialogTitle>
            <DialogDescription>
              Enter the payment id from the courier. We will try to fetch it straight away; if that fails you can verify it later.
            </DialogDescription>
          </DialogHeader>

          {outcome ? (
            <div
              className={`space-y-1 rounded-md border p-3 text-sm ${outcome.verified ? 'border-success/40 bg-success/5' : 'border-warning/40 bg-warning/10'}`}
            >
              <p className="flex items-center gap-2 font-medium">
                {outcome.verified ? <CheckCircle2 className="size-4 text-success" /> : <AlertTriangle className="size-4 text-warning" />}
                {outcome.verified ? 'Payment added and verified' : 'Payment saved as Pending/Unverified'}
              </p>
              <p className="text-xs text-muted-foreground">{outcome.message}</p>
            </div>
          ) : (
            <div className="space-y-3">
              {!single ? (
                <div className="space-y-1.5">
                  <label htmlFor="add-provider" className="text-xs font-medium">
                    Courier
                  </label>
                  <Select value={provider} onValueChange={setProvider}>
                    <SelectTrigger id="add-provider">
                      <SelectValue placeholder="Choose a courier" />
                    </SelectTrigger>
                    <SelectContent>
                      {providers.map((entry) => (
                        <SelectItem key={entry.id} value={entry.id}>
                          {entry.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              ) : null}
              <div className="space-y-1.5">
                <label htmlFor="add-payment-id" className="text-xs font-medium">
                  Payment ID <span className="text-destructive">*</span>
                </label>
                <input
                  id="add-payment-id"
                  value={paymentId}
                  onChange={(event) => setPaymentId(event.target.value)}
                  maxLength={80}
                  autoComplete="off"
                  className="h-9 w-full rounded-md border bg-transparent px-2 text-sm"
                  placeholder="e.g. 98765"
                />
              </div>
              <p className="text-[11px] text-muted-foreground">
                The courier id is stored as given. A failed lookup keeps the record so nothing is lost.
              </p>
            </div>
          )}

          <DialogFooter>
            <Button variant="outline" onClick={close}>
              {outcome ? 'Close' : 'Cancel'}
            </Button>
            {outcome ? (
              <Button variant="secondary" onClick={() => setOutcome(null)}>
                Add another
              </Button>
            ) : (
              <Button onClick={save} loading={pending} disabled={pending || paymentId.trim().length === 0}>
                Save
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

/** Verify action for an Unverified payment (spec 12.3). */
export function VerifyPaymentButton({ paymentId }: { paymentId: string }) {
  const router = useRouter();
  const [pending, setPending] = React.useState(false);

  const verify = async () => {
    setPending(true);
    const response = await verifyCourierPaymentAction({ paymentId });
    setPending(false);
    if (!response.ok) {
      toast.error(response.error);
      return;
    }
    toast.success('Verified with the courier.');
    router.refresh();
  };

  return (
    <Button size="sm" variant="outline" onClick={verify} loading={pending} disabled={pending}>
      <RefreshCw className="size-3.5" /> Verify
    </Button>
  );
}

/** Warning chips shared by the list and the detail page (spec 12.1). */
export function PaymentWarningChips({ warnings }: { warnings: string[] }) {
  if (warnings.length === 0) return <span className="text-xs text-muted-foreground">—</span>;
  return (
    <span className="flex flex-wrap gap-1">
      {warnings.map((warning) => (
        <Badge key={warning} variant={warning === 'Unverified' ? 'muted' : 'warning'}>
          {warning}
        </Badge>
      ))}
    </span>
  );
}
