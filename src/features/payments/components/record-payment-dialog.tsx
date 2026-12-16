'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogTrigger } from '@/components/ui/dialog';
import { ResponsiveDialog } from '@/components/shared/responsive-dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { recordCourierPaymentAction } from '@/features/payments/actions';
import { generateIdempotencyKey } from '@/lib/utils';

/**
 * Records one courier payment batch. The amount is what actually landed in the
 * bank, and the deductions are what the courier kept — they are captured
 * separately so the reconciliation gap is visible instead of being netted out.
 */
export function RecordPaymentDialog({ providers }: { providers: string[] }) {
  const router = useRouter();
  const [open, setOpen] = React.useState(false);
  const [provider, setProvider] = React.useState(providers[0] ?? 'Steadfast');
  const [paymentId, setPaymentId] = React.useState('');
  const [paidAt, setPaidAt] = React.useState('');
  const [amount, setAmount] = React.useState('');
  const [deliveryCharge, setDeliveryCharge] = React.useState('');
  const [codCharge, setCodCharge] = React.useState('');
  const [otherCharge, setOtherCharge] = React.useState('');
  const [returnCharge, setReturnCharge] = React.useState('');
  const [note, setNote] = React.useState('');
  const [pending, startTransition] = React.useTransition();
  const idempotencyRef = React.useRef<string>(generateIdempotencyKey());

  const reset = () => {
    setPaymentId('');
    setPaidAt('');
    setAmount('');
    setDeliveryCharge('');
    setCodCharge('');
    setOtherCharge('');
    setReturnCharge('');
    setNote('');
    idempotencyRef.current = generateIdempotencyKey();
  };

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    startTransition(async () => {
      const result = await recordCourierPaymentAction({
        provider,
        paymentId,
        paidAt,
        amount,
        deliveryCharge,
        codCharge,
        otherCharge,
        returnCharge,
        note,
        idempotencyKey: idempotencyRef.current,
      });
      if (result.ok) {
        toast.success('Courier payment recorded. Match orders to it next.');
        setOpen(false);
        reset();
        router.push(`/payments/${result.data.id}`);
      } else {
        toast.error(result.fieldErrors ? Object.values(result.fieldErrors).flat()[0] ?? result.error : result.error);
      }
    });
  };

  return (
    <>
      <Dialog open={open} onOpenChange={(next) => { setOpen(next); if (!next) reset(); }}>
        <DialogTrigger asChild>
          <Button>
            <Plus className="size-4" /> Record payment
          </Button>
        </DialogTrigger>
      </Dialog>
      {/* Money entry with several deductions: the drawer keeps the totals and the
          submit button in view while the keyboard is open. */}
      <ResponsiveDialog mobileDefaultHeight={0.64}
        open={open}
        onOpenChange={(next) => { setOpen(next); if (!next) reset(); }}
        title="Record a courier payment"
        description="Enter exactly what the courier transferred. Courier-retained charges are recorded separately from delivery charges billed to customers on orders."
        footer={
          <>
            <Button type="button" variant="outline" onClick={() => setOpen(false)} disabled={pending}>
              Cancel
            </Button>
            <Button type="submit" form="record-payment-form" loading={pending}>
              Record payment
            </Button>
          </>
        }
      >
        <form id="record-payment-form" onSubmit={submit}>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="provider">Courier</Label>
              <Input id="provider" value={provider} onChange={(event) => setProvider(event.target.value)} maxLength={40} required list="payment-providers" />
              <datalist id="payment-providers">
                {providers.map((name) => (
                  <option key={name} value={name} />
                ))}
              </datalist>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="paymentId">Payment id</Label>
              <Input id="paymentId" value={paymentId} onChange={(event) => setPaymentId(event.target.value)} maxLength={80} placeholder="Courier statement id" required />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="amount">Amount received</Label>
              <Input id="amount" value={amount} onChange={(event) => setAmount(event.target.value)} inputMode="decimal" placeholder="0.00" required />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="paidAt">Paid on</Label>
              <Input id="paidAt" type="date" value={paidAt} onChange={(event) => setPaidAt(event.target.value)} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="deliveryCharge">Courier delivery charges kept (batch)</Label>
              <Input id="deliveryCharge" value={deliveryCharge} onChange={(event) => setDeliveryCharge(event.target.value)} inputMode="decimal" placeholder="0.00" />
              <p className="text-xs text-muted-foreground">The courier&apos;s batch deduction; separate from the customer&apos;s order delivery charge.</p>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="codCharge">COD charges kept</Label>
              <Input id="codCharge" value={codCharge} onChange={(event) => setCodCharge(event.target.value)} inputMode="decimal" placeholder="0.00" />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="returnCharge">Return charges kept</Label>
              <Input id="returnCharge" value={returnCharge} onChange={(event) => setReturnCharge(event.target.value)} inputMode="decimal" placeholder="0.00" />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="otherCharge">Other charges kept</Label>
              <Input id="otherCharge" value={otherCharge} onChange={(event) => setOtherCharge(event.target.value)} inputMode="decimal" placeholder="0.00" />
            </div>
            <div className="space-y-1.5 sm:col-span-2">
              <Label htmlFor="note">Note (optional)</Label>
              <Textarea id="note" value={note} onChange={(event) => setNote(event.target.value)} rows={2} maxLength={500} placeholder="Bank reference, who confirmed it, etc." />
            </div>
          </div>
        </form>
      </ResponsiveDialog>
    </>
  );
}
