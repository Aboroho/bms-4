'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { AlertTriangle, CheckCircle2, CloudDownload, Loader2, RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { ConfirmDialog } from '@/components/shared/confirm-dialog';
import { MobileCreateFabButton } from '@/components/shared/mobile-create-fab';
import { ResponsiveDialog } from '@/components/shared/responsive-dialog';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { importCourierPaymentAction, resyncCourierPaymentAction, syncCourierPaymentsAction, updateCourierPaymentTotalsAction, verifyCourierPaymentAction } from '@/features/payments/actions';
import { formatMoney } from '@/lib/money';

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
    applied: boolean;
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
              Fetches each batch and its associated orders before writing. If any payment detail is missing or incomplete, nothing from this sync is applied.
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
              <p className={`flex items-center gap-2 text-sm font-medium ${result.applied ? 'text-success' : 'text-destructive'}`}>
                {result.applied ? <CheckCircle2 className="size-4" /> : <AlertTriangle className="size-4" />}
                {result.applied ? 'Sync finished — all updates committed' : 'Nothing changed — sync was not applied'}
              </p>
              {!result.applied ? (
                <p className="text-xs text-muted-foreground">At least one payment detail failed or was incomplete, so no payment or order was updated.</p>
              ) : null}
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
      <Button size="sm" onClick={() => setOpen(true)} disabled={providers.length === 0} className="hidden md:inline-flex">
        Add Payment
      </Button>
      <MobileCreateFabButton label="Add courier payment" onClick={() => setOpen(true)} disabled={providers.length === 0} />

      <ResponsiveDialog mobileDefaultHeight={0.68}
        open={open}
        onOpenChange={(next) => (next ? setOpen(true) : close())}
        title="Add payment"
        description="Enter the Steadfast payment ID. The payment totals and associated-order details are fetched from the courier API before they are saved."
        footer={
          <>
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
          </>
        }
      >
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
                A failed or incomplete lookup saves only an unverified payment reference; no partial totals or order matches are applied.
              </p>
            </div>
          )}

      </ResponsiveDialog>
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

/** A manual resync is atomic: it either applies the complete snapshot or changes nothing. */
export function ResyncCourierPaymentButton({ paymentId }: { paymentId: string }) {
  const router = useRouter();
  const [open, setOpen] = React.useState(false);
  const [pending, setPending] = React.useState(false);
  const [result, setResult] = React.useState<{
    matched: number;
    unmatched: number;
    totalOrderCount: number;
    matchedOrders: string[];
    unmatchedRows: Array<{
      reference: string;
      consignmentId: string | null;
      invoice: string | null;
      trackingCode: string | null;
      reason: string;
      canManualMatch: boolean;
    }>;
  } | null>(null);

  const resync = async () => {
    setPending(true);
    const response = await resyncCourierPaymentAction({ paymentId });
    setPending(false);
    if (!response.ok) {
      toast.error(response.error);
      return;
    }
    setResult(response.data);
    setOpen(false);
    router.refresh();
  };

  return (
    <>
      <Button size="sm" variant="outline" onClick={() => setOpen(true)} disabled={pending}>
        <RefreshCw className="size-3.5" /> Resync from courier
      </Button>
      <ConfirmDialog
        open={open}
        onOpenChange={setOpen}
        title="Resync this courier payment?"
        description="The latest complete payment summary and associated-order details will be fetched before any changes are saved."
        effects={
          <ul className="list-disc space-y-1 pl-4 text-xs">
            <li>Stale automatic matches will be removed and courier-payment data on those orders cleared.</li>
            <li>Manual matches and their manually entered amounts and charges will be preserved.</li>
            <li>Unmatched courier rows are shown in the results but are not saved as local orders.</li>
            <li>If fetching or validation fails, the payment and its orders remain unchanged.</li>
          </ul>
        }
        confirmLabel="Resync payment"
        tone="default"
        loading={pending}
        onConfirm={() => void resync()}
      />
      <Dialog open={result !== null} onOpenChange={(next) => { if (!next) setResult(null); }}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Payment resync complete</DialogTitle>
            <DialogDescription>
              {result?.matched ?? 0} matched and {result?.unmatched ?? 0} unmatched of {result?.totalOrderCount ?? 0} courier order(s).
              Unmatched details are transient and were not saved.
            </DialogDescription>
          </DialogHeader>
          {result ? (
            <Tabs defaultValue="matched" className="space-y-3">
              <TabsList aria-label="Resync reconciliation results">
                <TabsTrigger value="matched">Matched ({result.matched})</TabsTrigger>
                <TabsTrigger value="unmatched">Unmatched ({result.unmatched})</TabsTrigger>
              </TabsList>
              <TabsContent value="matched" className="max-h-64 overflow-y-auto rounded-md border p-3">
                {result.matchedOrders.length === 0 ? (
                  <p className="text-sm text-muted-foreground">No courier rows matched a system order.</p>
                ) : (
                  <ul className="space-y-1 text-sm">
                    {result.matchedOrders.map((code) => <li key={code} className="font-mono">{code}</li>)}
                  </ul>
                )}
              </TabsContent>
              <TabsContent value="unmatched" className="max-h-64 space-y-2 overflow-y-auto">
                {result.unmatchedRows.length === 0 ? (
                  <p className="rounded-md border p-3 text-sm text-muted-foreground">No unmatched courier orders.</p>
                ) : result.unmatchedRows.map((row) => (
                  <div key={row.reference} className="rounded-md border p-3 text-xs">
                    <p className="font-mono font-medium">{row.reference}</p>
                    <p className="break-all text-muted-foreground">
                      {row.consignmentId ? `Consignment ${row.consignmentId}` : 'No consignment ID'}
                      {row.invoice ? ` · invoice ${row.invoice}` : ''}
                      {row.trackingCode ? ` · tracking ${row.trackingCode}` : ''}
                    </p>
                    <p className="text-muted-foreground">{row.reason}</p>
                  </div>
                ))}
              </TabsContent>
            </Tabs>
          ) : null}
          <DialogFooter>
            <Button onClick={() => setResult(null)}>Done</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

/** Manual overrides are separate from immutable API figures and require a second confirmation. */
export function EditCourierPaymentTotalsDialog({
  paymentId,
  apiTotalCollected,
  totalCollectedOverride,
  apiTotalReceived,
  totalReceivedOverride,
  effectiveTotalReceived,
}: {
  paymentId: string;
  apiTotalCollected: string | null;
  totalCollectedOverride: string | null;
  apiTotalReceived: string | null;
  totalReceivedOverride: string | null;
  effectiveTotalReceived: string;
}) {
  const router = useRouter();
  const [open, setOpen] = React.useState(false);
  const [confirmOpen, setConfirmOpen] = React.useState(false);
  const [collected, setCollected] = React.useState(totalCollectedOverride ?? '');
  const [received, setReceived] = React.useState(totalReceivedOverride ?? '');
  const [pending, setPending] = React.useState(false);
  const collectedChanged = collected.trim() !== (totalCollectedOverride ?? '');
  const receivedChanged = received.trim() !== (totalReceivedOverride ?? '');
  const changed = collectedChanged || receivedChanged;
  const validOverride = [collected, received].every((value) => !value.trim() || /^\d+(\.\d{1,2})?$/.test(value.trim()));

  React.useEffect(() => {
    if (open) {
      setCollected(totalCollectedOverride ?? '');
      setReceived(totalReceivedOverride ?? '');
    }
  }, [open, totalCollectedOverride, totalReceivedOverride]);

  const apply = async (reason: string) => {
    setPending(true);
    const response = await updateCourierPaymentTotalsAction({
      paymentId,
      totalCollectedOverride: collected.trim() || null,
      totalReceivedOverride: received.trim() || null,
      reason,
      confirmed: true,
    });
    setPending(false);
    if (!response.ok) {
      toast.error(response.error);
      return;
    }
    toast.success('Payment totals updated. API-reported values were preserved.');
    setConfirmOpen(false);
    setOpen(false);
    router.refresh();
  };

  const shown = (value: string | null) => (value === null ? 'Not reported' : formatMoney(value));

  return (
    <>
      <Button size="sm" variant="outline" onClick={() => setOpen(true)}>
        Edit totals
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Edit payment totals</DialogTitle>
            <DialogDescription>Only total collected and total received can be overridden. Original courier API values remain stored and visible.</DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div className="rounded-md border border-destructive/40 bg-destructive/5 p-3 text-xs">
              <p className="flex items-center gap-2 font-semibold text-destructive">
                <AlertTriangle className="size-4" /> Financial override — check the courier statement first
              </p>
              <p className="mt-1 text-muted-foreground">These figures affect reconciliation. A reason and a separate confirmation are required. A blank field clears its override; if no received total was reported by the courier, the current manual total remains effective.</p>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="override-total-collected">Total collected</Label>
              <Input id="override-total-collected" inputMode="decimal" value={collected} onChange={(event) => setCollected(event.target.value)} placeholder={apiTotalCollected ?? 'No API figure'} />
              <p className="text-xs text-muted-foreground">Courier API: {shown(apiTotalCollected)} · Current override: {shown(totalCollectedOverride)}</p>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="override-total-received">Total received</Label>
              <Input id="override-total-received" inputMode="decimal" value={received} onChange={(event) => setReceived(event.target.value)} placeholder={apiTotalReceived ?? 'Enter manual total'} />
              <p className="text-xs text-muted-foreground">Courier API: {shown(apiTotalReceived)} · Effective currently: {formatMoney(effectiveTotalReceived)}</p>
            </div>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setOpen(false)} disabled={pending}>Cancel</Button>
            <Button type="button" variant="destructive" onClick={() => setConfirmOpen(true)} disabled={!changed || !validOverride || pending}>
              Review override
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <ConfirmDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        title="Confirm payment total override"
        description="You are changing the effective totals used by payment reconciliation. Verify the source figures before confirming."
        effects={
          <ul className="space-y-1 text-xs">
            <li>Total collected: {collected.trim() ? formatMoney(collected) : shown(apiTotalCollected)} (API remains {shown(apiTotalCollected)})</li>
            <li>Total received: {received.trim() ? formatMoney(received) : apiTotalReceived === null ? formatMoney(effectiveTotalReceived) : shown(apiTotalReceived)} (API remains {shown(apiTotalReceived)})</li>
            <li>Only these two overrides will change; order matches and courier charges are not edited.</li>
          </ul>
        }
        confirmLabel="Apply totals override"
        tone="destructive"
        requireReason
        reasonLabel="Reason for financial override"
        reasonPlaceholder="Cite the statement correction or source document (5+ characters)"
        loading={pending}
        onConfirm={(reason) => void apply(reason)}
      />
    </>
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
