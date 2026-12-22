'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { ClipboardCheck, Plus, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { ItemPicker, type PickedStockItem } from '@/features/purchases/ui/components//item-picker';
import { createAdjustmentAction } from '@/features/inventory/server/adjustment.actions';
import { ADJUSTMENT_REASON_LABELS, ADJUSTMENT_TEMPLATES, CORRECTION_BUCKETS, type AdjustmentKind } from '@/features/inventory/domain/adjustment.constants';
import { generateIdempotencyKey } from '@/lib/utils';
import { FieldError } from '@/components/shared/form-field';
import { useFieldErrors } from '@/lib/forms/field-errors';
import type { AdjustmentReasonKind, InventoryBucket } from '@prisma/client';
import { can } from '@/lib/auth/authorize';

type BucketOption = { value: InventoryBucket; label: string; scope: 'none' | 'store' };
type ReasonOption = { value: AdjustmentReasonKind; label: string };

type DraftLine = {
  key: string;
  item: PickedStockItem | null;
  sourceBucket: InventoryBucket;
  destinationBucket: InventoryBucket;
  quantity: string;
};

function newLine(): DraftLine {
  // Row key only: React identity for the draft row, never sent to the server.
  return { key: generateIdempotencyKey(), item: null, sourceBucket: 'NULL', destinationBucket: 'AVAILABLE', quantity: '1' };
}

/**
 * Adjustment document builder (policy §5).
 *
 * The header names the store, the date, the reason and the approval; every line
 * is one of the five types — stock increase, stock decrease, mark damaged,
 * recover damaged, or an explicit other correction. Posting writes one movement
 * per line and is irreversible — a posted adjustment is corrected by reversing it.
 */
export function AdjustmentForm({
  storeId,
  buckets,
  reasons,
  canPostDirectly = false,
}: {
  storeId: string;
  buckets?: BucketOption[];
  reasons?: ReasonOption[];
  /**
   * Policy §5.4: the creator cannot approve their own adjustment. Only an
   * administrator posts on save; everyone else saves drafts for a colleague.
   */
  canPostDirectly?: boolean;
}) {
  const router = useRouter();
  const bucketOptions: BucketOption[] = buckets ?? CORRECTION_BUCKETS;
  const reasonOptions =
    reasons ??
    (Object.keys(ADJUSTMENT_REASON_LABELS) as AdjustmentReasonKind[]).map((value) => ({ value, label: ADJUSTMENT_REASON_LABELS[value] }));
  const [template, setTemplate] = React.useState<AdjustmentKind>('INCREASE');
  const [adjustmentDate, setAdjustmentDate] = React.useState(() => new Date().toISOString().slice(0, 10));
  const [reasonKind, setReasonKind] = React.useState<AdjustmentReasonKind>('STOCK_COUNT');
  const [reason, setReason] = React.useState('');
  const [note, setNote] = React.useState('');
  /*
   * Policy §5.4: the person who writes an adjustment does not approve it. The
   * form therefore saves a draft by default; a colleague approves and posts it
   * from the list, and an administrator may post their own directly.
   */
  const [post, setPost] = React.useState(false);
  const [lines, setLines] = React.useState<DraftLine[]>(() => [newLine()]);
  const [pending, startTransition] = React.useTransition();
  const fieldErrors = useFieldErrors<'lines' | 'reason'>({ lines: 'lines', reason: 'reasonText' });
  const idempotencyRef = React.useRef<string>(generateIdempotencyKey());

  const activeTemplate = ADJUSTMENT_TEMPLATES.find((entry) => entry.value === template)!;
  const isCorrection = template === 'CORRECTION';

  const chooseTemplate = (value: AdjustmentKind) => {
    setTemplate(value);
    // Policy §5.3: workflow buckets move only through an explicit other correction.
    if (value === 'CORRECTION') setReasonKind('OTHER');
  };

  const updateLine = (key: string, patch: Partial<DraftLine>) => {
    setLines((current) => current.map((line) => (line.key === key ? { ...line, ...patch } : line)));
  };

  const bucketLabel = (bucket: InventoryBucket) => bucketOptions.find((option) => option.value === bucket)?.label ?? bucket;

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    if (lines.some((line) => !line.item)) {
      toast.error('Pick a stock item on every line.');
      return;
    }
    startTransition(async () => {
      const result = await createAdjustmentAction({
        storeId,
        adjustmentDate,
        reasonKind,
        reason,
        note,
        post,
        lines: lines.map((line) => ({
          stockItemId: line.item!.id,
          sourceBucket: isCorrection ? line.sourceBucket : activeTemplate.source!,
          destinationBucket: isCorrection ? line.destinationBucket : activeTemplate.destination!,
          quantity: line.quantity,
          reason: null,
        })),
        idempotencyKey: idempotencyRef.current,
      });
      if (result.ok) {
        toast.success(post ? `Adjustment ${result.data.code} posted.` : `Draft ${result.data.code} saved.`);
        idempotencyRef.current = generateIdempotencyKey();
        setLines([newLine()]);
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
      <div className="space-y-4">
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Header</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-2">
              <Label>Adjustment type</Label>
              <Select value={template} onValueChange={(value) => chooseTemplate(value as AdjustmentKind)}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {ADJUSTMENT_TEMPLATES.map((option) => (
                    <SelectItem key={option.value} value={option.value}>
                      {option.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className="text-xs text-muted-foreground">{activeTemplate.description}</p>
            </div>
            <div className="space-y-2">
              <Label htmlFor="adjustmentDate">Date</Label>
              <Input id="adjustmentDate" type="date" value={adjustmentDate} onChange={(event) => setAdjustmentDate(event.target.value)} required />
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
            <div className="space-y-2 sm:col-span-2">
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
            <div className="space-y-2 sm:col-span-2">
              <Label htmlFor="note">Note (optional)</Label>
              <Textarea id="note" value={note} onChange={(event) => setNote(event.target.value)} rows={2} maxLength={500} placeholder="Any extra context for the ledger" />
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex-row items-center justify-between space-y-0">
            <CardTitle className="text-base">Lines</CardTitle>
            <Button type="button" size="sm" variant="outline" onClick={() => setLines((current) => [...current, newLine()])}>
              <Plus className="size-4" /> Add line
            </Button>
          </CardHeader>
          <CardContent className="space-y-4">
            {lines.map((line, index) => (
              <div key={line.key} className="space-y-3 rounded-lg border p-3">
                <div className="flex items-start justify-between gap-2">
                  <p className="text-xs font-medium text-muted-foreground">Line {index + 1}</p>
                  {lines.length > 1 ? (
                    <Button type="button" size="icon" variant="ghost" className="size-7" onClick={() => setLines((current) => current.filter((entry) => entry.key !== line.key))}>
                      <Trash2 className="size-4" aria-label="Remove line" />
                    </Button>
                  ) : null}
                </div>
                {line.item ? (
                  <div className="flex items-start justify-between gap-3 rounded-lg border bg-muted/30 p-3">
                    <div className="min-w-0">
                      <p className="break-words text-sm font-medium">{line.item.title}</p>
                      <p className="font-mono text-xs text-muted-foreground">
                        {line.item.sku}
                        {line.item.variantLabel ? ` · ${line.item.variantLabel}` : ''}
                      </p>
                    </div>
                    <Button type="button" size="sm" variant="ghost" onClick={() => updateLine(line.key, { item: null })}>
                      Change
                    </Button>
                  </div>
                ) : (
                  <ItemPicker
                    storeId={storeId}
                    onPick={(picked) => {
                      fieldErrors.clear('lines');
                      updateLine(line.key, { item: picked });
                    }}
                    placeholder="Search by product name or SKU…"
                  />
                )}
                <div className="grid gap-3 sm:grid-cols-3">
                  {isCorrection ? (
                    <>
                      <div className="space-y-2">
                        <Label>From</Label>
                        {/* Policy §1: Null is a black hole with no balance, so it
                            can never run short. Every other bucket holds real
                            units and must cover what leaves it. */}
                        <p className="text-xs text-muted-foreground">
                          The source must already hold the units — except Null (no balance), which has nothing to run short of.
                        </p>
                        <Select value={line.sourceBucket} onValueChange={(value) => updateLine(line.key, { sourceBucket: value as InventoryBucket })}>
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
                      </div>
                      <div className="space-y-2">
                        <Label>To</Label>
                        <Select value={line.destinationBucket} onValueChange={(value) => updateLine(line.key, { destinationBucket: value as InventoryBucket })}>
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
                      </div>
                    </>
                  ) : (
                    <div className="space-y-2 sm:col-span-2">
                      <Label>Movement</Label>
                      <p className="flex h-9 items-center rounded-md border bg-muted/30 px-3 text-sm">
                        {bucketLabel(activeTemplate.source!)} → {bucketLabel(activeTemplate.destination!)}
                      </p>
                    </div>
                  )}
                  <div className="space-y-2">
                    <Label htmlFor={`quantity-${line.key}`}>Quantity</Label>
                    <Input
                      id={`quantity-${line.key}`}
                      type="number"
                      min="1"
                      step="1"
                      value={line.quantity}
                      onChange={(event) => updateLine(line.key, { quantity: event.target.value })}
                      inputMode="numeric"
                      required
                    />
                  </div>
                </div>
              </div>
            ))}
            <FieldError id="lines" message={fieldErrors.errors.lines} />
          </CardContent>
        </Card>
      </div>

      <Card className="h-fit">
        <CardHeader>
          <CardTitle className="text-base">Before you save</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3 text-sm">
          <div className="flex items-start gap-2 rounded-md bg-muted/40 p-2.5 text-xs">
            <ClipboardCheck className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
            <span>
              Saving writes an adjustment document (ADJ-xxxxxx) and one ledger movement per line. A posted adjustment cannot be edited or deleted — reverse it and record a
              replacement instead.
            </span>
          </div>
          {canPostDirectly ? (
            <label className="flex items-start gap-2 text-xs">
              <input type="checkbox" checked={post} onChange={(event) => setPost(event.target.checked)} className="mt-0.5 size-4" />
              <span>
                <span className="font-medium">Post immediately</span>
                <span className="block text-muted-foreground">
                  Leave this off to save a draft for a colleague to approve and post — you cannot approve your own adjustment.
                </span>
              </span>
            </label>
          ) : (
            <p className="rounded-md bg-muted/40 p-2.5 text-xs text-muted-foreground">
              Saving creates a draft. A colleague approves and posts it, so nothing moves until a second person has checked the document.
            </p>
          )}
          <dl className="space-y-1.5 text-xs">
            <div className="flex justify-between gap-2">
              <dt className="text-muted-foreground">Type</dt>
              <dd className="font-medium">{activeTemplate.label}</dd>
            </div>
            <div className="flex justify-between gap-2">
              <dt className="text-muted-foreground">Lines</dt>
              <dd className="font-medium tabular-nums">{lines.length}</dd>
            </div>
            <div className="flex justify-between gap-2">
              <dt className="text-muted-foreground">Units</dt>
              <dd className="font-medium tabular-nums">{lines.reduce((total, line) => total + (Number(line.quantity) || 0), 0)}</dd>
            </div>
          </dl>
          <Button type="submit" className="w-full" loading={pending} disabled={pending}>
            {post ? 'Post adjustment' : 'Save draft'}
          </Button>
        </CardContent>
      </Card>
    </form>
  );
}
