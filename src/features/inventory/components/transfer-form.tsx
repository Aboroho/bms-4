'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { ArrowRight, Plus, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { EmptyState } from '@/components/ui/empty-state';
import { FormStages, type FormStage } from '@/components/shared/form-stages';
import { FieldError } from '@/components/shared/form-field';
import { useFieldErrors } from '@/lib/forms/field-errors';
import { TransferItemPicker } from '@/features/inventory/components/transfer-item-picker';
import { createTransferAction, updateTransferAction } from '@/features/inventory/transfer-actions';
import { useLocalDraft } from '@/lib/use-local-draft';
import { Package } from 'lucide-react';
import { generateIdempotencyKey } from '@/lib/utils';

type DraftLine = {
  stockItemId: string;
  productId: string;
  sku: string;
  title: string;
  variantLabel: string | null;
  imageUrl: string | null;
  quantity: number;
};
type TransferDraft = { fromStoreId: string; toStoreId: string; note: string; lines: DraftLine[] };

/**
 * Transfer builder. Drafts never move stock, so the page can be filled in
 * gradually; sending is a separate, explicit step on the transfer detail page.
 */
export type TransferFormInitial = {
  transferId: string;
  code: string;
  expectedVersion: number;
  fromStoreId: string;
  toStoreId: string;
  note: string;
  lines: DraftLine[];
};

export function TransferForm({
  stores,
  defaultFromStoreId,
  initial,
}: {
  stores: Array<{ id: string; name: string }>;
  defaultFromStoreId: string;
  /** Present when editing a draft transfer (spec 4.5). */
  initial?: TransferFormInitial;
}) {
  const router = useRouter();
  const [draft, setDraft] = React.useState<TransferDraft>(
    initial
      ? { fromStoreId: initial.fromStoreId, toStoreId: initial.toStoreId, note: initial.note, lines: initial.lines }
      : { fromStoreId: defaultFromStoreId, toStoreId: '', note: '', lines: [] },
  );
  const { clear: clearDraft } = useLocalDraft<TransferDraft>('bms-transfer-draft-v2', draft, (saved) => {
    if (saved) setDraft({ ...saved, fromStoreId: saved.fromStoreId || defaultFromStoreId });
  });
  const [pending, startTransition] = React.useTransition();
  const fieldErrors = useFieldErrors<'fromStoreId' | 'toStoreId' | 'lines'>({
    fromStoreId: 'transfer-from-store',
    toStoreId: 'transfer-to-store',
    lines: 'transfer-items',
  });
  const idempotencyRef = React.useRef<string>(generateIdempotencyKey());

  /**
   * Add every variant the picker handed over in one go. A single variant can no
   * longer collide with itself; duplicates are filtered by stock item id.
   */
  const addItems = (picked: Array<{ item: { id: string; productId: string; sku: string; title: string; variantLabel: string | null; imageUrl: string | null }; quantity: number }>) => {
    setDraft((current) => {
      const additions = picked
        .filter((entry) => !current.lines.some((line) => line.stockItemId === entry.item.id))
        .map((entry) => ({
          stockItemId: entry.item.id,
          productId: entry.item.productId,
          sku: entry.item.sku,
          title: entry.item.title,
          variantLabel: entry.item.variantLabel,
          imageUrl: entry.item.imageUrl,
          quantity: Math.max(1, entry.quantity),
        }));
      if (additions.length === 0) return current;
      return { ...current, lines: [...current.lines, ...additions] };
    });
    fieldErrors.clear('lines');
  };

  const updateLine = (stockItemId: string, quantity: number) => {
    setDraft((current) => ({
      ...current,
      lines: current.lines.map((line) => (line.stockItemId === stockItemId ? { ...line, quantity } : line)),
    }));
  };

  const removeLine = (stockItemId: string) => {
    setDraft((current) => ({ ...current, lines: current.lines.filter((line) => line.stockItemId !== stockItemId) }));
  };

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    if (!draft.toStoreId) {
      toast.error('Choose the receiving store.');
      return;
    }
    if (draft.lines.length === 0) {
      toast.error('Add at least one item.');
      return;
    }
    startTransition(async () => {
      if (initial) {
        const updated = await updateTransferAction({
          transferId: initial.transferId,
          expectedVersion: initial.expectedVersion,
          fromStoreId: draft.fromStoreId,
          toStoreId: draft.toStoreId,
          note: draft.note || null,
          lines: draft.lines.map((line) => ({ stockItemId: line.stockItemId, quantity: line.quantity })),
        });
        if (updated.ok) {
          clearDraft();
          toast.success(`Draft ${initial.code} updated.`);
          router.push(`/transfers/${initial.transferId}`);
          router.refresh();
          return;
        }
        toast.error(updated.error);
        return;
      }
      const result = await createTransferAction({
        fromStoreId: draft.fromStoreId,
        toStoreId: draft.toStoreId,
        note: draft.note,
        lines: draft.lines.map((line) => ({ stockItemId: line.stockItemId, quantity: line.quantity })),
        idempotencyKey: idempotencyRef.current,
      });
      if (result.ok) {
        idempotencyRef.current = generateIdempotencyKey();
        clearDraft();
        setDraft({ fromStoreId: draft.fromStoreId, toStoreId: '', note: '', lines: [] });
        toast.success(`Transfer ${result.data.code} saved as a draft.`);
        router.push(`/transfers/${result.data.id}`);
      } else {
        // Put the message under the control it belongs to, and move the cursor there.
        if (!fieldErrors.setFromServer(result.fieldErrors)) {
          toast.error(result.error);
        } else {
          toast.error(result.error);
        }
      }
    });
  };

  const totalUnits = draft.lines.reduce((sum, line) => sum + (Number.isFinite(line.quantity) ? line.quantity : 0), 0);
  const destinationStores = stores.filter((store) => store.id !== draft.fromStoreId);

  const stages: FormStage[] = [
    { id: 'stage-route', label: 'Route', hint: 'From & to store', done: Boolean(draft.fromStoreId && draft.toStoreId) },
    { id: 'stage-items', label: 'Items', hint: `${totalUnits} unit${totalUnits === 1 ? '' : 's'}`, done: draft.lines.length > 0, error: draft.lines.length === 0 },
    { id: 'stage-save', label: 'Review', hint: 'Save draft', done: false },
  ];

  return (
    <form onSubmit={submit} className="grid gap-4 lg:grid-cols-[1fr_300px]">
      <div className="space-y-4 lg:col-span-2">
        <FormStages stages={stages} />
      </div>
      <div className="space-y-4">
        <Card id="stage-route" className="scroll-mt-32">
          <CardHeader>
            <CardTitle className="text-base">1. Route</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-3 sm:grid-cols-[1fr_auto_1fr] sm:items-end">
            <div className="space-y-2">
              <Label htmlFor="transfer-from-store">From store</Label>
              <Select value={draft.fromStoreId} onValueChange={(value) => setDraft((current) => ({ ...current, fromStoreId: value, toStoreId: current.toStoreId === value ? '' : current.toStoreId }))}>
                <SelectTrigger id="transfer-from-store">
                  <SelectValue placeholder="Choose store" />
                </SelectTrigger>
                <SelectContent>
                  {stores.map((store) => (
                    <SelectItem key={store.id} value={store.id}>
                      {store.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <FieldError id="transfer-from-store" message={fieldErrors.errors.fromStoreId} />
            </div>
            <ArrowRight className="mb-2 hidden size-5 text-muted-foreground sm:block" aria-hidden />
            <div className="space-y-2">
              <Label htmlFor="transfer-to-store">To store</Label>
              <Select value={draft.toStoreId} onValueChange={(value) => { fieldErrors.clear('toStoreId'); setDraft((current) => ({ ...current, toStoreId: value })); }}>
                <SelectTrigger id="transfer-to-store">
                  <SelectValue placeholder="Choose store" />
                </SelectTrigger>
                <SelectContent>
                  {destinationStores.map((store) => (
                    <SelectItem key={store.id} value={store.id}>
                      {store.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <FieldError id="transfer-to-store" message={fieldErrors.errors.toStoreId} />
            </div>
          </CardContent>
        </Card>

        <Card id="stage-items" className="scroll-mt-32">
          <CardHeader>
            <CardTitle className="text-base">2. Items</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <TransferItemPicker storeId={draft.fromStoreId || null} onAdd={addItems} excludeIds={draft.lines.map((line) => line.stockItemId)} />
            <FieldError id="transfer-items" message={fieldErrors.errors.lines} />
            {draft.lines.length === 0 ? (
              <EmptyState icon={Package} title="No items yet" description="Availability shown in the picker is for the sending store." />
            ) : (
              <div className="divide-y rounded-lg border">
                {draft.lines.map((line) => (
                  <div key={line.stockItemId} className="flex flex-wrap items-center gap-3 p-3">
                    {line.imageUrl ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={line.imageUrl} alt="" className="size-10 shrink-0 rounded border object-cover" />
                    ) : (
                      <span className="flex size-10 shrink-0 items-center justify-center rounded border bg-muted text-muted-foreground">
                        <Package className="size-4" aria-hidden />
                      </span>
                    )}
                    <div className="min-w-0 flex-1">
                      <p className="break-words text-sm font-medium">{line.title}</p>
                      <p className="font-mono text-xs text-muted-foreground">
                        {line.sku}
                        {line.variantLabel ? ` · ${line.variantLabel}` : ''}
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      <Label htmlFor={`qty-${line.stockItemId}`} className="sr-only">
                        Quantity
                      </Label>
                      <Input
                        id={`qty-${line.stockItemId}`}
                        type="number"
                        min="1"
                        step="1"
                        value={line.quantity}
                        onChange={(event) => updateLine(line.stockItemId, Number(event.target.value))}
                        className="w-20 tabular-nums"
                        inputMode="numeric"
                      />
                      <Button type="button" size="icon-sm" variant="ghost" className="text-muted-foreground hover:text-destructive" onClick={() => removeLine(line.stockItemId)} aria-label={`Remove ${line.sku}`}>
                        <Trash2 className="size-4" />
                      </Button>
                    </div>
                  </div>
                ))}
              </div>
            )}
            <div className="pt-1">
              <Label htmlFor="transfer-note">Note (optional)</Label>
              <Textarea
                id="transfer-note"
                value={draft.note}
                onChange={(event) => setDraft((current) => ({ ...current, note: event.target.value }))}
                rows={2}
                maxLength={500}
                placeholder="Why are these items moving? e.g. Restocking the Bogura shop"
              />
            </div>
          </CardContent>
        </Card>
      </div>

      <Card id="stage-save" className="h-fit scroll-mt-32">
        <CardHeader>
          <CardTitle className="text-base">3. Review &amp; save</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3 text-sm">
          <dl className="space-y-1.5 text-xs">
            <div className="flex justify-between gap-2">
              <dt className="text-muted-foreground">Lines</dt>
              <dd className="font-medium tabular-nums">{draft.lines.length}</dd>
            </div>
            <div className="flex justify-between gap-2">
              <dt className="text-muted-foreground">Units</dt>
              <dd className="font-medium tabular-nums">{totalUnits}</dd>
            </div>
            <div className="flex justify-between gap-2">
              <dt className="text-muted-foreground">Saved as</dt>
              <dd className="font-medium">Draft</dd>
            </div>
          </dl>
          <p className="rounded-md bg-muted/40 p-2 text-xs text-muted-foreground">
            Saving a draft does not move stock. Stock leaves the sending store only when you send it, and reaches the destination when it is received.
          </p>
          <Button type="submit" className="w-full" loading={pending} disabled={pending || draft.lines.length === 0 || !draft.toStoreId}>
            {pending ? null : <Plus className="size-4" />} {pending ? 'Saving…' : initial ? 'Save changes' : 'Save draft transfer'}
          </Button>
          {!pending && (draft.lines.length === 0 || !draft.toStoreId) ? (
            <p className="text-center text-xs text-muted-foreground">
              {!draft.toStoreId ? 'Choose a destination store to continue.' : 'Add at least one item to continue.'}
            </p>
          ) : null}
        </CardContent>
      </Card>
    </form>
  );
}
