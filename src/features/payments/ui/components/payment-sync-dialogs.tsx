'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { AlertTriangle, CheckCircle2, RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { ConfirmDialog } from '@/components/shared/confirm-dialog';
import { MobileCreateFabButton } from '@/components/shared/mobile-create-fab';
import { ResponsiveDialog } from '@/components/shared/responsive-dialog';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { importCourierPaymentAction, resyncCourierPaymentAction, verifyCourierPaymentAction } from '@/features/payments/server/actions';
import type { CourierPaymentUnmatchedRow } from '@/integrations/courier/types';
import { can } from '@/lib/auth/authorize';

type Provider = { id: string; name: string; supportsPayments: boolean };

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
              <p className="text-xs text-muted-foreground">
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
    unmatchedRows: CourierPaymentUnmatchedRow[];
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
            <li>Existing non-automatic associations and their recorded amounts remain unchanged.</li>
            <li>Unmatched courier details are saved as the latest snapshot, but are not saved as local orders.</li>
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
              The latest unmatched details were saved with this payment.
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
                ) : result.unmatchedRows.map((row, index) => (
                  <div key={`${row.invoice ?? row.consignmentId ?? 'unmatched'}-${index}`} className="rounded-md border p-3 text-xs">
                    <p className="font-mono font-medium">Order ID: {row.invoice ?? 'Not reported'}</p>
                    <p className="break-all text-muted-foreground">Consignment ID: {row.consignmentId ?? 'Not reported'}</p>
                    <p className="text-muted-foreground">{row.customerName ?? 'Name not reported'} · {row.customerPhone ?? 'Phone not reported'}</p>
                    <p className="mt-1 text-muted-foreground">
                      COD {row.codAmount ?? '—'} · Collected {row.collectedAmount ?? '—'} · Delivery {row.deliveryCharge ?? '—'} · COD charge {row.codCharge ?? '—'} · Total received {row.totalReceived ?? '—'}
                    </p>
                    <p className="mt-1 text-muted-foreground">{row.reason}</p>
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
