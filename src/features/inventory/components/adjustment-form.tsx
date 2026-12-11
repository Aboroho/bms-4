'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { ArrowDownCircle, ArrowUpCircle, ClipboardCheck } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { Checkbox } from '@/components/ui/checkbox';
import { ItemPicker, type PickedStockItem } from '@/features/purchases/components/item-picker';
import { createAdjustmentAction } from '@/features/inventory/adjustment-actions';
import { ADJUSTABLE_BUCKETS, ADJUSTMENT_REASON_LABELS } from '@/features/inventory/adjustment-constants';
import { cn, generateIdempotencyKey } from '@/lib/utils';
import { FieldError } from '@/components/shared/form-field';
import { useFieldErrors } from '@/lib/forms/field-errors';
import type { AdjustmentReasonKind, StockBucket } from '@prisma/client';

type BucketOption = { value: StockBucket; label: string };
type ReasonOption = { value: AdjustmentReasonKind; label: string };

/**
 * Manual stock correction form. The direction, bucket and reason are explicit
 * because every adjustment lands in the immutable ledger and the audit log —
 * a "stock count" and a "write-off" are different business events.
 */
export function AdjustmentForm({
  storeId,
  buckets,
  reasons,
  canOverrideNegative,
}: {
  storeId: string;
  buckets?: BucketOption[];
  reasons?: ReasonOption[];
  canOverrideNegative: boolean;
}) {
  const router = useRouter();
  const bucketOptions = buckets ?? ADJUSTABLE_BUCKETS;
  const reasonOptions =
    reasons ??
    (Object.keys(ADJUSTMENT_REASON_LABELS) as AdjustmentReasonKind[]).map((value) => ({ value, label: ADJUSTMENT_REASON_LABELS[value] }));
  const [item, setItem] = React.useState<PickedStockItem | null>(null);
  const [direction, setDirection] = React.useState<1 | -1>(1);
  const [bucket, setBucket] = React.useState<StockBucket>('SELLABLE');
  const [quantity, setQuantity] = React.useState('1');
  const [reasonKind, setReasonKind] = React.useState<AdjustmentReasonKind>('STOCK_COUNT');
  const [reason, setReason] = React.useState('');
  const [note, setNote] = React.useState('');
  const [allowNegative, setAllowNegative] = React.useState(false);
  const [overrideReason, setOverrideReason] = React.useState('');
  const [pending, startTransition] = React.useTransition();
  const fieldErrors = useFieldErrors<'stockItemId' | 'quantity' | 'reason' | 'overrideReason'>({
    stockItemId: 'stockItem',
    quantity: 'quantity',
    reason: 'reasonText',
    overrideReason: 'overrideReason',
  });
  const idempotencyRef = React.useRef<string>(generateIdempotencyKey());

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    if (!item) {
      toast.error('Pick the stock item you are adjusting.');
      return;
    }
    startTransition(async () => {
      const result = await createAdjustmentAction({
        storeId,
        stockItemId: item.id,
        bucket,
        direction,
        quantity,
        reasonKind,
        reason,
        note,
        allowNegative,
        overrideReason: allowNegative ? overrideReason || null : null,
        idempotencyKey: idempotencyRef.current,
      });
      if (result.ok) {
        toast.success(`Adjustment ${result.data.code} recorded.`);
        idempotencyRef.current = generateIdempotencyKey();
        setItem(null);
        setQuantity('1');
        setReason('');
        setNote('');
        setAllowNegative(false);
        router.refresh();
      } else {
        // Field-level messages go under their control; the toast carries the summary.
        if (!fieldErrors.setFromServer(result.fieldErrors)) toast.error(result.error);
      }
    });
  };

  return (
    <form onSubmit={submit} className="grid gap-4 lg:grid-cols-[1fr_320px]">
      <Card>
        <CardHeader>
          <CardTitle className="text-base">What are you correcting?</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="stockItem">Stock item</Label>
            {item ? (
              <div className="flex items-start justify-between gap-3 rounded-lg border bg-muted/30 p-3">
                <div className="min-w-0">
                  <p className="break-words text-sm font-medium">{item.title}</p>
                  <p className="font-mono text-xs text-muted-foreground">
                    {item.sku}
                    {item.variantLabel ? ` · ${item.variantLabel}` : ''}
                  </p>
                </div>
                <Button type="button" size="sm" variant="ghost" onClick={() => setItem(null)}>
                  Change
                </Button>
              </div>
            ) : (
              <ItemPicker storeId={storeId} onPick={(picked) => { fieldErrors.clear('stockItemId'); setItem(picked); }} placeholder="Search by product name or SKU…" />
            )}
            <FieldError id="stockItem" message={fieldErrors.errors.stockItemId} />
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-2">
              <Label>Direction</Label>
              <div className="flex overflow-hidden rounded-md border">
                {[
                  { value: 1 as const, label: 'Increase', icon: ArrowUpCircle },
                  { value: -1 as const, label: 'Decrease', icon: ArrowDownCircle },
                ].map((option) => (
                  <button
                    key={option.label}
                    type="button"
                    onClick={() => setDirection(option.value)}
                    aria-pressed={direction === option.value}
                    className={cn(
                      'flex h-9 flex-1 items-center justify-center gap-1.5 text-sm font-medium transition-colors',
                      direction === option.value ? 'bg-primary text-primary-foreground' : 'bg-transparent hover:bg-accent',
                    )}
                  >
                    <option.icon className="size-4" /> {option.label}
                  </button>
                ))}
              </div>
            </div>
            <div className="space-y-2">
              <Label htmlFor="quantity">Quantity</Label>
              <Input
                id="quantity"
                type="number"
                min="1"
                step="1"
                value={quantity}
                onChange={(event) => setQuantity(event.target.value)}
                inputMode="numeric"
                required
              />
              <FieldError id="quantity" message={fieldErrors.errors.quantity} />
            </div>
          </div>

          <div className="space-y-2">
            <Label>Stock bucket</Label>
            <Select value={bucket} onValueChange={(value) => setBucket(value as StockBucket)}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {bucketOptions.map((option) => (
                  <SelectItem key={option.value} value={option.value}>
                    {option.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <p className="text-xs text-muted-foreground">Damaged and pending-inspection units are tracked separately from sellable stock.</p>
          </div>

          <div className="space-y-2">
            <Label htmlFor="reasonKind">Reason</Label>
            <Select value={reasonKind} onValueChange={(value) => setReasonKind(value as AdjustmentReasonKind)}>
              <SelectTrigger id="reasonKind">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {reasonOptions.map((option) => (
                  <SelectItem key={option.value} value={option.value}>
                    {option.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-2">
            <Label htmlFor="reasonText">
              Detail <span className="text-destructive">*</span>
            </Label>
            <Textarea
              id="reasonText"
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              rows={2}
              maxLength={500}
              placeholder="What happened? e.g. Counted 3 pairs missing during monthly stock take"
              required
            />
            <FieldError id="reasonText" message={fieldErrors.errors.reason} />
          </div>
          <div className="space-y-2">
            <Label htmlFor="note">Note (optional)</Label>
            <Textarea id="note" value={note} onChange={(event) => setNote(event.target.value)} rows={2} maxLength={500} placeholder="Any extra context for the ledger" />
          </div>
          {canOverrideNegative && direction === -1 ? (
            <div className="space-y-2 rounded-md border border-destructive/30 bg-destructive/5 p-2">
              <label className="flex items-start gap-2 text-xs">
                <Checkbox checked={allowNegative} onCheckedChange={(checked) => setAllowNegative(checked === true)} />
                <span>
                  <span className="font-medium">Override — allow Available to go negative</span>
                  <span className="block text-muted-foreground">
                    Reserved stock exceeds the resulting On-hand quantity. Overriding is recorded on the adjustment and flagged in the ledger.
                  </span>
                </span>
              </label>
              {allowNegative ? (
                <div className="space-y-1 pl-6">
                  <Label htmlFor="overrideReason" className="text-xs">
                    Override reason <span className="text-destructive">*</span>
                  </Label>
                  <Textarea
                    id="overrideReason"
                    value={overrideReason}
                    onChange={(event) => setOverrideReason(event.target.value)}
                    rows={2}
                    maxLength={500}
                    placeholder="Why the reserved quantity must be exceeded (at least 5 characters)"
                  />
                </div>
              ) : null}
            </div>
          ) : null}
        </CardContent>
      </Card>

      <Card className="h-fit">
        <CardHeader>
          <CardTitle className="text-base">Before you save</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3 text-sm">
          <div className="flex items-start gap-2 rounded-md bg-muted/40 p-2.5 text-xs">
            <ClipboardCheck className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
            <span>
              An adjustment writes a ledger entry, an adjustment document (ADJ-xxxxxx) and an activity record. Nothing is edited in place and the history cannot be
              deleted.
            </span>
          </div>
          <dl className="space-y-1.5 text-xs">
            <div className="flex justify-between gap-2">
              <dt className="text-muted-foreground">Item</dt>
              <dd className="break-all font-medium">{item ? item.sku : '—'}</dd>
            </div>
            <div className="flex justify-between gap-2">
              <dt className="text-muted-foreground">Change</dt>
              <dd className="font-medium tabular-nums">
                {direction === 1 ? '+' : '−'}
                {quantity || 0}
              </dd>
            </div>
            <div className="flex justify-between gap-2">
              <dt className="text-muted-foreground">Bucket</dt>
              <dd className="font-medium">{bucketOptions.find((option) => option.value === bucket)?.label ?? bucket}</dd>
            </div>
            <div className="flex justify-between gap-2">
              <dt className="text-muted-foreground">Reason</dt>
              <dd className="font-medium">{reasonOptions.find((option) => option.value === reasonKind)?.label ?? reasonKind}</dd>
            </div>
          </dl>
          <Button type="submit" className="w-full" loading={pending} disabled={!item || pending}>
            Record adjustment
          </Button>
        </CardContent>
      </Card>
    </form>
  );
}
