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
import { ItemPicker, type PickedStockItem } from '@/features/purchases/components/item-picker';
import { createAdjustmentAction } from '@/features/inventory/adjustment-actions';
import {
  ADJUSTMENT_PRESET_OPTIONS,
  ADJUSTMENT_REASON_OPTIONS,
  type AdjustmentPresetKey,
  type AdjustmentReason,
} from '@/features/inventory/adjustment-constants';
import { BUCKET_SHORT_LABELS, type Bucket } from '@/features/inventory/buckets';
import { cn, generateIdempotencyKey } from '@/lib/utils';
import { FieldError } from '@/components/shared/form-field';
import { useFieldErrors } from '@/lib/forms/field-errors';

/**
 * Manual stock correction form.
 *
 * One correction at a time: pick the item, pick what happened (found stock,
 * removed stock, damaged, recovered), enter a quantity and a reason. The bucket
 * pair comes from the preset so the form can only submit pairs the service
 * accepts — a free bucket picker would let a user write a movement the policy
 * refuses, and the ledger would be the place the mistake surfaced.
 */
export function AdjustmentForm({ storeId }: { storeId: string }) {
  const router = useRouter();
  const [item, setItem] = React.useState<PickedStockItem | null>(null);
  const [presetKey, setPresetKey] = React.useState<AdjustmentPresetKey>('INCREASE');
  const [quantity, setQuantity] = React.useState('1');
  const [reasonKind, setReasonKind] = React.useState<AdjustmentReason>('STOCK_COUNT');
  const [reason, setReason] = React.useState('');
  const [note, setNote] = React.useState('');
  const [pending, startTransition] = React.useTransition();
  const fieldErrors = useFieldErrors<'variantId' | 'quantity' | 'reason'>({
    variantId: 'variant',
    quantity: 'quantity',
    reason: 'reasonText',
  });
  const idempotencyRef = React.useRef<string>(generateIdempotencyKey());

  const preset = ADJUSTMENT_PRESET_OPTIONS.find((option) => option.value === presetKey) ?? ADJUSTMENT_PRESET_OPTIONS[0];
  const direction = preset.from === 'NULL' ? 1 : preset.to === 'NULL' ? -1 : preset.to === 'DAMAGED' ? -1 : 1;

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    if (!item) {
      toast.error('Pick the variant you are adjusting.');
      return;
    }
    startTransition(async () => {
      const result = await createAdjustmentAction({
        storeId,
        reason: `${reason || preset.label}${note ? ` — ${note}` : ''}`,
        notes: note || null,
        lines: [
          {
            variantId: item.id,
            fromBucket: preset.from as Bucket,
            toBucket: preset.to as Bucket,
            quantity,
            note: note || null,
          },
        ],
        idempotencyKey: idempotencyRef.current,
      });
      if (result.ok) {
        toast.success(`Adjustment ${result.data.code} recorded.`);
        idempotencyRef.current = generateIdempotencyKey();
        setItem(null);
        setQuantity('1');
        setReason('');
        setNote('');
        router.refresh();
      } else if (!fieldErrors.setFromServer(result.fieldErrors)) {
        toast.error(result.error);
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
            <Label htmlFor="variant">Variant</Label>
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
              <ItemPicker storeId={storeId} onPick={(picked) => { fieldErrors.clear('variantId'); setItem(picked); }} placeholder="Search by product name or SKU…" />
            )}
            <FieldError id="variant" message={fieldErrors.errors.variantId} />
          </div>

          <div className="space-y-2">
            <Label>Correction</Label>
            <div className="grid gap-2 sm:grid-cols-2">
              {ADJUSTMENT_PRESET_OPTIONS.map((option) => {
                const active = option.value === presetKey;
                const Icon = option.to === 'ON_HAND' || option.from === 'NULL' ? ArrowUpCircle : ArrowDownCircle;
                return (
                  <button
                    key={option.value}
                    type="button"
                    onClick={() => setPresetKey(option.value)}
                    aria-pressed={active}
                    className={cn(
                      'flex items-start gap-2 rounded-md border p-2.5 text-left text-sm transition-colors',
                      active ? 'border-primary bg-primary/5' : 'hover:bg-accent',
                    )}
                  >
                    <Icon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                    <span className="min-w-0">
                      <span className="block font-medium">{option.label}</span>
                      <span className="block text-xs text-muted-foreground">{option.description}</span>
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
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
            <div className="space-y-2">
              <Label htmlFor="reasonKind">Reason</Label>
              <Select value={reasonKind} onValueChange={(value) => setReasonKind(value as AdjustmentReason)}>
                <SelectTrigger id="reasonKind">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {ADJUSTMENT_REASON_OPTIONS.map((option) => (
                    <SelectItem key={option.value} value={option.value}>
                      {option.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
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
              <dt className="text-muted-foreground">Movement</dt>
              <dd className="font-medium">
                {BUCKET_SHORT_LABELS[preset.from as Bucket]} → {BUCKET_SHORT_LABELS[preset.to as Bucket]}
              </dd>
            </div>
            <div className="flex justify-between gap-2">
              <dt className="text-muted-foreground">Reason</dt>
              <dd className="font-medium">{ADJUSTMENT_REASON_OPTIONS.find((option) => option.value === reasonKind)?.label ?? reasonKind}</dd>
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
