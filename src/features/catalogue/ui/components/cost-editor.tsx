'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { setStockItemCostAction } from '@/features/catalogue/server/actions';
import { formatMoney } from '@/lib/money';

export function CostEditor({
  productId,
  stockItemId,
  label,
  currentCost,
}: {
  productId: string;
  /** The sellable row whose cost changes — a variant's stock item or a regular product's single one. */
  stockItemId: string;
  label: string;
  currentCost: string | null;
}) {
  const router = useRouter();
  const [open, setOpen] = React.useState(false);
  const [cost, setCost] = React.useState(currentCost ?? '');
  const [reason, setReason] = React.useState('');
  const [pending, startTransition] = React.useTransition();

  const submit = () => {
    if (reason.trim().length < 5) {
      toast.error('Please provide a reason of at least 5 characters.');
      return;
    }
    startTransition(async () => {
      const result = await setStockItemCostAction({
        productId,
        stockItemId,
        cost: cost.trim() === '' ? null : cost.trim(),
        reason: reason.trim(),
      });
      if (result.ok) {
        toast.success('Unit cost updated.');
        setOpen(false);
        setReason('');
        router.refresh();
      } else toast.error(result.error);
    });
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="ghost" size="sm" className="h-7 px-2 text-xs">
          Edit cost
        </Button>
      </DialogTrigger>
      {/* @mobile-ok short dialog: a handful of controls, readable at phone width */}
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Set unit cost</DialogTitle>
          <DialogDescription>
            {label} · current cost {currentCost ? formatMoney(currentCost) : 'not set'}. Cost is the one authoritative current cost of this sellable item. Orders and
            purchases snapshot it when they are created, so changing it never re-prices
            past documents and never writes a stock movement.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="space-y-1.5">
            <Label htmlFor="cost">New unit cost (৳)</Label>
            <Input id="cost" inputMode="decimal" value={cost} onChange={(event) => setCost(event.target.value)} placeholder="Leave empty to clear" />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="cost-reason">
              Reason <span className="text-destructive">*</span>
            </Label>
            <Textarea id="cost-reason" value={reason} onChange={(event) => setReason(event.target.value)} rows={3} maxLength={500} />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => setOpen(false)} disabled={pending}>
            Cancel
          </Button>
          <Button onClick={submit} loading={pending}>
            Save cost
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
