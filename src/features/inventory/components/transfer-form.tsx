'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { ArrowRight, Package, Plus, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { EmptyState } from '@/components/ui/empty-state';
import { ConfirmDialog } from '@/components/shared/confirm-dialog';
import { FieldError } from '@/components/shared/form-field';
import { useFieldErrors } from '@/lib/forms/field-errors';
import { TransferItemPicker } from '@/features/inventory/components/transfer-item-picker';
import { createTransferAction } from '@/features/inventory/transfer-actions';
import { useLocalDraft } from '@/lib/use-local-draft';
import { generateIdempotencyKey } from '@/lib/utils';

type DraftLine = {
  /** The variant id — the identity every transfer line stores. */
  variantId: string;
  productId: string;
  sku: string;
  title: string;
  variantLabel: string | null;
  imageUrl: string | null;
  quantity: number;
};
type TransferDraft = { fromStoreId: string; toStoreId: string; note: string; lines: DraftLine[] };

/**
 * Transfer builder.
 *
 * There is no draft stage: posting a transfer moves stock out of the sending
 * store and into the receiving store in one transaction. So the form is a
 * single review step — the confirmation dialog spells out the effect — and the
 * only correction afterwards is a reversal, made from the transfer's page.
 */
export function TransferForm({
  stores,
  defaultFromStoreId,
}: {
  stores: Array<{ id: string; name: string }>;
  defaultFromStoreId: string;
}) {
  const router = useRouter();
  const [draft, setDraft] = React.useState<TransferDraft>({ fromStoreId: defaultFromStoreId, toStoreId: '', note: '', lines: [] });
  const { clear: clearDraft } = useLocalDraft<TransferDraft>('bms-transfer-draft-v3', draft, (saved) => {
    if (saved) setDraft({ ...saved, fromStoreId: saved.fromStoreId || defaultFromStoreId });
  });
  const [pending, startTransition] = React.useTransition();
  const [confirming, setConfirming] = React.useState(false);
  const fieldErrors = useFieldErrors<'fromStoreId' | 'toStoreId' | 'lines'>({
    fromStoreId: 'transfer-from-store',
    toStoreId: 'transfer-to-store',
    lines: 'transfer-items',
  });
  const idempotencyRef = React.useRef<string>(generateIdempotencyKey());

  /** Add every variant the picker handed over; a variant appears at most once. */
  const addItems = (picked: Array<{ item: { id: string; productId: string; sku: string; title: string; variantLabel: string | null; imageUrl: string | null }; quantity: number }>) => {
    setDraft((current) => {
      const additions = picked
        .filter((entry) => !current.lines.some((line) => line.variantId === entry.item.id))
        .map((entry) => ({
          variantId: entry.item.id,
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

  const updateLine = (variantId: string, quantity: number) => {
    setDraft((current) => ({
      ...current,
      lines: current.lines.map((line) => (line.variantId === variantId ? { ...line, quantity } : line)),
    }));
  };

  const removeLine = (variantId: string) => {
    setDraft((current) => ({ ...current, lines: current.lines.filter((line) => line.variantId !== variantId) }));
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
    setConfirming(true);
  };

  const post = () => {
    startTransition(async () => {
      const result = await createTransferAction({
        fromStoreId: draft.fromStoreId,
        toStoreId: draft.toStoreId,
        note: draft.note || null,
        lines: draft.lines.map((line) => ({ variantId: line.variantId, quantity: line.quantity })),
        idempotencyKey: idempotencyRef.current,
      });
      setConfirming(false);
      if (result.ok) {
        idempotencyRef.current = generateIdempotencyKey();
        clearDraft();
        toast.success(`Transfer ${result.data.code} posted — stock moved.`);
        router.push(`/transfers/${result.data.id}`);
      } else if (!fieldErrors.setFromServer(result.fieldErrors)) {
        toast.error(result.error);
      }
    });
  };

  const totalUnits = draft.lines.reduce((sum, line) => sum + (Number.isFinite(line.quantity) ? line.quantity : 0), 0);
  const destinationStores = stores.filter((store) => store.id !== draft.fromStoreId);
  const fromName = stores.find((store) => store.id === draft.fromStoreId)?.name ?? 'the sending store';
  const toName = stores.find((store) => store.id === draft.toStoreId)?.name ?? 'the receiving store';

  return (
    <>
      <form onSubmit={submit} className="grid gap-4 lg:grid-cols-[1fr_300px]">
        <div className="space-y-4">
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Route</CardTitle>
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

          <Card>
            <CardHeader>
              <CardTitle className="text-base">Items</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              <TransferItemPicker storeId={draft.fromStoreId || null} onAdd={addItems} excludeIds={draft.lines.map((line) => line.variantId)} />
              <FieldError id="transfer-items" message={fieldErrors.errors.lines} />
              {draft.lines.length === 0 ? (
                <EmptyState icon={Package} title="No items yet" description="Availability shown in the picker is for the sending store." />
              ) : (
                <div className="divide-y rounded-lg border">
                  {draft.lines.map((line) => (
                    <div key={line.variantId} className="flex flex-wrap items-center gap-3 p-3">
                      {line.imageUrl ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img loading="lazy" decoding="async" src={line.imageUrl} alt="" className="size-10 shrink-0 rounded border object-cover" />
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
                        <Label htmlFor={`qty-${line.variantId}`} className="sr-only">
                          Quantity
                        </Label>
                        <Input
                          id={`qty-${line.variantId}`}
                          type="number"
                          min="1"
                          step="1"
                          value={line.quantity}
                          onChange={(event) => updateLine(line.variantId, Number(event.target.value))}
                          className="w-20 tabular-nums"
                          inputMode="numeric"
                        />
                        <Button type="button" size="icon-sm" variant="ghost" className="text-muted-foreground hover:text-destructive" onClick={() => removeLine(line.variantId)} aria-label={`Remove ${line.sku}`}>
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

        <Card className="h-fit">
          <CardHeader>
            <CardTitle className="text-base">Review &amp; move</CardTitle>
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
                <dt className="text-muted-foreground">From</dt>
                <dd className="max-w-[60%] truncate text-right font-medium">{fromName}</dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="text-muted-foreground">To</dt>
                <dd className="max-w-[60%] truncate text-right font-medium">{toName}</dd>
              </div>
            </dl>
            <p className="rounded-md bg-muted/40 p-2 text-xs text-muted-foreground">
              Posting moves stock immediately: it leaves the sending store and arrives at the destination in the same ledger entry. If it needs undoing, reverse
              it from the transfer&apos;s page.
            </p>
            <Button type="submit" className="w-full" loading={pending} disabled={pending || draft.lines.length === 0 || !draft.toStoreId}>
              {pending ? null : <Plus className="size-4" />} {pending ? 'Moving…' : 'Move stock'}
            </Button>
            {!pending && (draft.lines.length === 0 || !draft.toStoreId) ? (
              <p className="text-center text-xs text-muted-foreground">
                {!draft.toStoreId ? 'Choose a destination store to continue.' : 'Add at least one item to continue.'}
              </p>
            ) : null}
          </CardContent>
        </Card>
      </form>

      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title="Move this stock now?"
        description={`${totalUnits} unit(s) of ${draft.lines.length} line(s) leave ${fromName} and arrive at ${toName}. Both balances change immediately.`}
        confirmLabel="Move stock"
        onConfirm={() => post()}
        loading={pending}
      />
    </>
  );
}
