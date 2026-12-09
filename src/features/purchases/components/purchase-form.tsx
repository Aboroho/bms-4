'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { toast } from 'sonner';
import { Plus, Save, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { FormField } from '@/components/shared/form-field';
import { FormBanner } from '@/components/shared/form-banner';
import { EmptyState } from '@/components/ui/empty-state';
import { ItemPicker, type PickedStockItem } from '@/features/purchases/components/item-picker';
import { createPurchaseAction, updatePurchaseAction } from '@/features/purchases/actions';
import { formatMoney, lineAmount, sum } from '@/lib/money';
import { PackageSearch } from 'lucide-react';
import { toDateInputValue } from '@/lib/dates';
import { useLocalDraft } from '@/lib/use-local-draft';

const formSchema = z.object({
  storeId: z.string().min(1, 'Choose a store'),
  purchaseDate: z.string().min(1, 'Choose a date'),
  supplierId: z.string(),
  supplierName: z.string(),
  supplierContactPerson: z.string(),
  supplierPhone: z.string(),
  supplierEmail: z.string(),
  supplierAddress: z.string(),
  supplierInvoiceNo: z.string(),
  declaredTotal: z.string(),
  extraCharge: z.string(),
  note: z.string(),
});
type FormValues = z.infer<typeof formSchema>;

type DraftLine = {
  stockItemId: string;
  sku: string;
  title: string;
  variantLabel: string | null;
  quantity: string;
  plannedUnitCost: string;
};

export type PurchaseFormInitial = {
  purchaseId: string;
  code: string;
  expectedVersion: number;
  /** True once any stock has arrived: lines are locked, header stays editable. */
  hasReceipts: boolean;
  storeId: string;
  purchaseDate: string;
  supplierId: string;
  supplierName: string;
  supplierContactPerson: string;
  supplierPhone: string;
  supplierEmail: string;
  supplierAddress: string;
  supplierInvoiceNo: string;
  declaredTotal: string;
  extraCharge: string;
  note: string;
  lines: DraftLine[];
};

export function PurchaseForm({
  stores,
  activeStoreId,
  showCosts,
  suppliers = [],
  initial,
}: {
  stores: Array<{ id: string; name: string }>;
  activeStoreId: string;
  showCosts: boolean;
  /** Active suppliers offered by the supplier directory, if the user may read it. */
  suppliers?: Array<{ id: string; name: string; contactPerson: string | null; phone: string | null }>;
  /** Present when editing an existing purchase. */
  initial?: PurchaseFormInitial;
}) {
  const router = useRouter();
  const [serverError, setServerError] = React.useState<string | null>(null);
  const [pending, setPending] = React.useState(false);
  const [lines, setLines] = React.useState<DraftLine[]>(initial?.lines ?? []);
  const [lineError, setLineError] = React.useState<string | null>(null);
  const [idempotencyKey] = React.useState(() => (typeof crypto !== 'undefined' ? crypto.randomUUID() : String(Date.now())));
  const form = useForm<FormValues>({
    resolver: zodResolver(formSchema),
    defaultValues: {
      storeId: activeStoreId && activeStoreId !== 'all' ? activeStoreId : stores[0]?.id ?? '',
      purchaseDate: initial?.purchaseDate ?? toDateInputValue(new Date()),
      supplierId: initial?.supplierId ?? '',
      supplierName: initial?.supplierName ?? '',
      supplierContactPerson: initial?.supplierContactPerson ?? '',
      supplierPhone: initial?.supplierPhone ?? '',
      supplierEmail: initial?.supplierEmail ?? '',
      supplierAddress: initial?.supplierAddress ?? '',
      supplierInvoiceNo: initial?.supplierInvoiceNo ?? '',
      declaredTotal: initial?.declaredTotal ?? '',
      extraCharge: initial?.extraCharge ?? '',
      note: initial?.note ?? '',
    },
  });
  const storeId = form.watch('storeId');

  // Local draft recovery only (no server drafts): the draft is cleared on success.
  const draftValues = form.watch();
  const { clear: clearDraft, hasDraft } = useLocalDraft<{ values: FormValues; lines: DraftLine[] }>(
    'bms-purchase-draft',
    React.useMemo(() => ({ values: draftValues, lines }), [draftValues, lines]),
    (draft) => {
      if (draft && Array.isArray(draft.lines)) {
        setLines(draft.lines);
        if (draft.values) form.reset(draft.values);
      }
    },
  );

  const addItem = (item: PickedStockItem) => {
    setLines((previous) => [
      ...previous,
      {
        stockItemId: item.id,
        sku: item.sku,
        title: item.title,
        variantLabel: item.variantLabel,
        quantity: '1',
        plannedUnitCost: showCosts ? item.listPrice : '',
      },
    ]);
    setLineError(null);
  };

  const updateLine = (index: number, patch: Partial<DraftLine>) => {
    setLines((previous) => previous.map((line, i) => (i === index ? { ...line, ...patch } : line)));
  };

  const errorText = (value: string) => {
    if (!value) return null;
    return /^\d+(\.\d{1,2})?$/.test(value) ? null : 'Enter a valid number';
  };

  const totals = React.useMemo(() => {
    const lineCosts = lines.map((line) => {
      const quantity = Number(line.quantity) || 0;
      const cost = line.plannedUnitCost || '0';
      return lineAmount(quantity, cost);
    });
    const goods = sum(lineCosts);
    const extra = form.watch('extraCharge') || '0';
    const declared = form.watch('declaredTotal') || '';
    return { goods, extra, declared, total: goods.add(extra || '0'), lineCosts };
  }, [lines, form]);

  const onSubmit = form.handleSubmit(async (values) => {
    setServerError(null);
    setLineError(null);
    if (lines.length === 0) {
      setLineError('Add at least one item.');
      return;
    }
    for (const line of lines) {
      if (!Number.isInteger(Number(line.quantity)) || Number(line.quantity) <= 0) {
        setLineError('Every line needs a whole quantity above zero.');
        return;
      }
      if (errorText(line.plannedUnitCost)) {
        setLineError('Check the planned unit costs.');
        return;
      }
    }
    setPending(true);
    if (initial) {
      // Once stock has arrived the lines are fixed history: only the header
      // (supplier, date, invoice, note) may change, exactly as spec 5.4 requires.
      const header = await updatePurchaseAction({
        purchaseId: initial.purchaseId,
        expectedVersion: initial.expectedVersion,
        purchaseDate: values.purchaseDate,
        supplierId: values.supplierId || null,
        supplierName: values.supplierName || null,
        supplierContactPerson: values.supplierContactPerson || null,
        supplierPhone: values.supplierPhone || null,
        supplierEmail: values.supplierEmail || null,
        supplierAddress: values.supplierAddress || null,
        supplierInvoiceNo: values.supplierInvoiceNo || null,
        declaredTotal: values.declaredTotal || null,
        extraCharge: values.extraCharge || null,
        note: values.note || null,
      });
      setPending(false);
      if (header.ok) {
        toast.success(`Purchase ${initial.code} updated.`);
        router.push(`/purchases/${initial.purchaseId}`);
        router.refresh();
        return;
      }
      setServerError(header.error);
      return;
    }
    const result = await createPurchaseAction({
      ...values,
      supplierId: values.supplierId || null,
      supplierName: values.supplierName || null,
      supplierContactPerson: values.supplierContactPerson || null,
      supplierPhone: values.supplierPhone || undefined,
      supplierEmail: values.supplierEmail || '',
      supplierAddress: values.supplierAddress || null,
      supplierInvoiceNo: values.supplierInvoiceNo || null,
      declaredTotal: values.declaredTotal || null,
      extraCharge: values.extraCharge || null,
      note: values.note || null,
      lines: lines.map((line) => ({
        stockItemId: line.stockItemId,
        quantity: Number(line.quantity),
        plannedUnitCost: line.plannedUnitCost || null,
      })),
      idempotencyKey,
    });
    setPending(false);
    if (result.ok) {
      clearDraft();
      toast.success(`Purchase ${result.data.code} created.`);
      router.push(`/purchases/${result.data.id}`);
      router.refresh();
      return;
    }
    setServerError(result.error);
    if (result.fieldErrors?.lines) setLineError(result.fieldErrors.lines[0] ?? null);
    if (result.fieldErrors) {
      for (const [field, messages] of Object.entries(result.fieldErrors)) {
        if (field in form.getValues() && field !== 'lines') form.setError(field as keyof FormValues, { message: messages[0] });
      }
    }
  });

  return (
    <form onSubmit={onSubmit} className="grid gap-5 lg:grid-cols-[1fr_340px]" noValidate>
      <div className="space-y-5">
        {serverError ? <FormBanner title={initial ? 'Could not update purchase' : 'Could not save purchase'} description={serverError} /> : null}
        {initial?.hasReceipts ? (
          <FormBanner
            tone="info"
            title="Received quantities and costs are locked"
            description="Stock has already arrived for this purchase, so the supplier and date can still change but the items and quantities cannot. Historical receiving batches are never rewritten."
          />
        ) : null}
        {hasDraft ? (
          <FormBanner
            tone="info"
            title="Draft restored"
            description={
              <span>
                Unsaved entries from this browser were recovered. <button type="button" className="underline" onClick={() => { clearDraft(); form.reset(); setLines([]); }}>Discard draft</button>
              </span>
            }
          />
        ) : null}
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Purchase details</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-4 sm:grid-cols-2">
            <FormField id="storeId" label="Receiving store" required error={form.formState.errors.storeId?.message} description="Stock lands in this store when received.">
              <Select value={storeId} onValueChange={(value) => form.setValue('storeId', value, { shouldValidate: true })}>
                <SelectTrigger id="storeId">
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
            </FormField>
            <FormField id="purchaseDate" label="Purchase date" required error={form.formState.errors.purchaseDate?.message}>
              <Input id="purchaseDate" type="date" {...form.register('purchaseDate')} />
            </FormField>
            <FormField
              id="supplierId"
              label="Supplier"
              description="Picks from the supplier directory; the purchase keeps its own copy of these details."
            >
              <Select
                value={form.watch('supplierId') || 'none'}
                onValueChange={(value) => {
                  const picked = suppliers.find((supplier) => supplier.id === value);
                  form.setValue('supplierId', picked ? picked.id : '');
                  if (picked) {
                    form.setValue('supplierName', picked.name);
                    form.setValue('supplierContactPerson', picked.contactPerson ?? '');
                    form.setValue('supplierPhone', picked.phone ?? '');
                  }
                }}
              >
                <SelectTrigger id="supplierId">
                  <SelectValue placeholder="Choose a supplier" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">No supplier record</SelectItem>
                  {suppliers.map((supplier) => (
                    <SelectItem key={supplier.id} value={supplier.id}>
                      {supplier.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </FormField>
            <FormField id="supplierName" label="Supplier name on this purchase">
              <Input id="supplierName" {...form.register('supplierName')} />
            </FormField>
            <FormField id="supplierContactPerson" label="Contact person">
              <Input id="supplierContactPerson" {...form.register('supplierContactPerson')} />
            </FormField>
            <FormField id="supplierPhone" label="Supplier phone" error={form.formState.errors.supplierPhone?.message}>
              <Input id="supplierPhone" inputMode="tel" {...form.register('supplierPhone')} />
            </FormField>
            <FormField id="supplierInvoiceNo" label="Supplier invoice no.">
              <Input id="supplierInvoiceNo" {...form.register('supplierInvoiceNo')} />
            </FormField>
            <FormField id="supplierEmail" label="Supplier email" className="sm:col-span-2" error={form.formState.errors.supplierEmail?.message}>
              <Input id="supplierEmail" type="email" {...form.register('supplierEmail')} />
            </FormField>
            <FormField id="supplierAddress" label="Supplier address" className="sm:col-span-2">
              <Input id="supplierAddress" {...form.register('supplierAddress')} />
            </FormField>
            <FormField id="note" label="Internal note" className="sm:col-span-2">
              <Textarea id="note" rows={2} {...form.register('note')} />
            </FormField>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">Items</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            {initial?.hasReceipts ? (
              <p className="text-xs text-muted-foreground">
                Items are locked because stock has already been received against this purchase.
              </p>
            ) : (
              <ItemPicker storeId={storeId} onPick={addItem} excludeIds={lines.map((line) => line.stockItemId)} showAvailability={false} placeholder="Search products to purchase…" />
            )}
            {lineError ? (
              <p className="text-xs font-medium text-destructive" role="alert">
                {lineError}
              </p>
            ) : null}
            {lines.length === 0 ? (
              <EmptyState icon={PackageSearch} title="No items yet" description="Search above to add the items you are purchasing." />
            ) : (
              <div className="overflow-x-auto rounded-lg border">
                <Table>
                  <TableHeader>
                    <TableRow className="bg-muted/40 hover:bg-muted/40">
                      <TableHead>Item</TableHead>
                      <TableHead className="w-24 text-right">Qty</TableHead>
                      {showCosts ? <TableHead className="w-28 text-right">Unit cost</TableHead> : null}
                      {showCosts ? <TableHead className="w-28 text-right">Line cost</TableHead> : null}
                      <TableHead className="w-10" />
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {lines.map((line, index) => (
                      <TableRow key={line.stockItemId}>
                        <TableCell>
                          <p className="text-sm font-medium">{line.title}</p>
                          <p className="font-mono text-xs text-muted-foreground">
                            {line.sku}
                            {line.variantLabel ? ` · ${line.variantLabel}` : ''}
                          </p>
                        </TableCell>
                        <TableCell>
                          <Input
                            value={line.quantity}
                            onChange={(event) => updateLine(index, { quantity: event.target.value })}
                            inputMode="numeric"
                            className="h-8 w-20 text-right tabular-nums"
                            aria-label={`Quantity for ${line.sku}`}
                          />
                        </TableCell>
                        {showCosts ? (
                          <TableCell>
                            <Input
                              value={line.plannedUnitCost}
                              onChange={(event) => updateLine(index, { plannedUnitCost: event.target.value })}
                              inputMode="decimal"
                              className="h-8 w-24 text-right tabular-nums"
                              aria-label={`Planned unit cost for ${line.sku}`}
                            />
                          </TableCell>
                        ) : null}
                        {showCosts ? <TableCell className="text-right tabular-nums">{formatMoney(totals.lineCosts[index])}</TableCell> : null}
                        <TableCell>
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-sm"
                            disabled={Boolean(initial?.hasReceipts)}
                            onClick={() => setLines((previous) => previous.filter((_, i) => i !== index))}
                            aria-label="Remove line"
                          >
                            <Trash2 className="size-3.5" />
                          </Button>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            )}
            <p className="text-xs text-muted-foreground">
              <Plus className="mr-1 inline size-3" aria-hidden /> Search above to add another item. Each SKU can appear once per purchase.
            </p>
          </CardContent>
        </Card>
      </div>

      <div className="space-y-5">
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Totals</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3 text-sm">
            {showCosts ? (
              <>
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Line cost total</span>
                  <span className="tabular-nums">{formatMoney(totals.goods)}</span>
                </div>
                <FormField id="extraCharge" label="Extra charges (৳)" hint="Header-level only — never distributed into item costs." error={errorText(form.watch('extraCharge')) ?? undefined}>
                  <Input id="extraCharge" inputMode="decimal" className="text-right tabular-nums" {...form.register('extraCharge')} />
                </FormField>
                <FormField id="declaredTotal" label="Supplier declared total (৳)" hint="Optional invoice figure for reconciliation." error={errorText(form.watch('declaredTotal')) ?? undefined}>
                  <Input id="declaredTotal" inputMode="decimal" className="text-right tabular-nums" {...form.register('declaredTotal')} />
                </FormField>
                <div className="flex justify-between border-t pt-2 font-semibold">
                  <span>Goods + extra</span>
                  <span className="tabular-nums">{formatMoney(totals.goods.add(totals.extra || '0'))}</span>
                </div>
              </>
            ) : (
              <p className="text-xs text-muted-foreground">Cost totals are hidden for your role.</p>
            )}
            <p className="rounded-md bg-muted/50 p-2 text-xs text-muted-foreground">
              Stock only moves when you receive. Delivery status is tracked on the purchase, independent of payment to the supplier.
            </p>
          </CardContent>
        </Card>
        <div className="flex flex-col gap-2">
          <Button type="submit" loading={pending}>
            <Save className="size-4" /> {initial ? 'Save changes' : 'Create purchase'}
          </Button>
          <Button type="button" variant="outline" onClick={() => router.back()}>
            Cancel
          </Button>
        </div>
      </div>
    </form>
  );
}
