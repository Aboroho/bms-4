'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { toast } from 'sonner';
import { PackagePlus, Save, SaveAll } from 'lucide-react';
import { FORM_ACTION_BAR_SPACE, MobileFormActions } from '@/components/shared/mobile-form-actions';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { FieldRow, FormField } from '@/components/shared/form-field';
import { FormBanner } from '@/components/shared/form-banner';
import { FormErrorSummary } from '@/components/shared/form-error-summary';
import { FormStages, type FormStage } from '@/components/shared/form-stages';
import { applyServerFieldErrors, focusField, focusOnInvalid } from '@/lib/forms/focus';
import { PurchaseProductPicker } from '@/features/purchases/ui/components//purchase-product-picker';
import {
  PurchaseProductList,
  hasAnyQuantity,
  productQuantity,
  productValue,
  type DraftProduct,
} from '@/features/purchases/ui/components//purchase-product-list';
import { createPurchaseAction, savePurchaseEditAction } from '@/features/purchases/server/actions';
import { formatMoney, sum } from '@/lib/money';
import { toDateInputValue } from '@/lib/dates';
import { useLocalDraft } from '@/lib/use-local-draft';
import { generateIdempotencyKey } from '@/lib/utils';
import { sortPurchaseDraft } from '@/features/purchases/domain/purchase-sorting';

const formSchema = z.object({
  storeId: z.string().min(1, 'Choose a store'),
  purchaseDate: z.string().min(1, 'Choose a date'),
  vendorId: z.string(),
  vendorName: z.string(),
  vendorContactPerson: z.string(),
  vendorPhone: z.string(),
  vendorEmail: z.string(),
  vendorAddress: z.string(),
  invoiceNo: z.string(),
  declaredTotal: z.string(),
  extraCharge: z.string(),
  note: z.string(),
});
type FormValues = z.infer<typeof formSchema>;

type PurchaseLineInput = { id: string | null; stockItemId: string; quantity: number; unitCost: string | null };

export type PurchaseFormInitial = {
  purchaseId: string;
  code: string;
  expectedVersion: number;
  /**
   * True once any stock has arrived. Lines stay editable for the ordered
   * quantity, but never below what was already received or written off (§3.7).
   */
  hasReceipts: boolean;
  storeId: string;
  purchaseDate: string;
  vendorId: string;
  vendorName: string;
  vendorContactPerson: string;
  vendorPhone: string;
  vendorEmail: string;
  vendorAddress: string;
  invoiceNo: string;
  declaredTotal: string;
  extraCharge: string;
  note: string;
  /** Line snapshots grouped by base product (the edit page rebuilds them). */
  products: DraftProduct[];
};

export function PurchaseForm({
  stores,
  activeStoreId,
  showCosts,
  suppliers = [],
  categories = [],
  brands = [],
  initial,
}: {
  stores: Array<{ id: string; name: string }>;
  activeStoreId: string;
  showCosts: boolean;
  /** Active suppliers offered by the supplier directory, if the user may read it. */
  suppliers?: Array<{ id: string; name: string; contactPerson: string | null; phone: string | null }>;
  /** Filter options for the purchase product picker. */
  categories?: Array<{ id: string; name: string }>;
  brands?: Array<{ id: string; name: string }>;
  /** Present when editing an existing purchase. */
  initial?: PurchaseFormInitial;
}) {
  const router = useRouter();
  const [serverError, setServerError] = React.useState<string | null>(null);
  const [pending, setPending] = React.useState(false);
  const [products, setProducts] = React.useState<DraftProduct[]>(initial?.products ?? []);
  const [pickerOpen, setPickerOpen] = React.useState(false);
  const [lineError, setLineError] = React.useState<string | null>(null);
  // A retried submit must reuse its key, but "Save & create another" needs a
  // fresh one so the next purchase is a new record rather than a 409.
  const idempotencyKeyRef = React.useRef(generateIdempotencyKey());
  const nextIdempotencyKey = () => {
    idempotencyKeyRef.current = generateIdempotencyKey();
    return idempotencyKeyRef.current;
  };
  const stayOnFormRef = React.useRef(false);
  const form = useForm<FormValues>({
    resolver: zodResolver(formSchema),
    defaultValues: {
      storeId: activeStoreId && activeStoreId !== 'all' ? activeStoreId : stores[0]?.id ?? '',
      purchaseDate: initial?.purchaseDate ?? toDateInputValue(new Date()),
      vendorId: initial?.vendorId ?? '',
      vendorName: initial?.vendorName ?? '',
      vendorContactPerson: initial?.vendorContactPerson ?? '',
      vendorPhone: initial?.vendorPhone ?? '',
      vendorEmail: initial?.vendorEmail ?? '',
      vendorAddress: initial?.vendorAddress ?? '',
      invoiceNo: initial?.invoiceNo ?? '',
      declaredTotal: initial?.declaredTotal ?? '',
      extraCharge: initial?.extraCharge ?? '',
      note: initial?.note ?? '',
    },
  });
  const storeId = form.watch('storeId');

  /*
   * Local draft recovery is a CREATE-form feature only. Editing loads the
   * form exclusively from the server's purchase data: with `enabled: false`
   * the hook neither reads nor writes `bms-purchase-draft`, so an unsaved
   * create draft can never overwrite an existing purchase — and editing can
   * never leak its values into the create-form draft slot. The receipt
   * lifecycle is unrelated and untouched: receipt drafts are persisted
   * server-side records, not this browser-local form state.
   */
  const draftValues = form.watch();
  const { clear: clearDraft, hasDraft } = useLocalDraft<{ values: FormValues; products: DraftProduct[] }>(
    'bms-purchase-draft',
    React.useMemo(() => ({ values: draftValues, products }), [draftValues, products]),
    (draft) => {
      if (draft && Array.isArray(draft.products)) {
        // Legacy drafts may predate the shared ordering; sorting on restore
        // keeps the list identical to a freshly picked one.
        setProducts(sortPurchaseDraft(draft.products));
        if (draft.values) form.reset(draft.values);
      }
    },
    {
      enabled: !initial,
      // Persist only meaningful states: a pristine or just-reset form must
      // never (re)create a draft — this is what keeps "Save & create
      // another" (which resets the form after a successful create, AFTER the
      // draft was cleared) from writing an empty draft back.
      // A header field counts as meaningful when the user typed anything into
      // it (storeId/purchaseDate carry defaults, so they are excluded); a
      // variant counts when a quantity or a unit cost was entered.
      shouldPersist: (draft) =>
        draft.products.some((product) =>
          product.variants.some((variant) => Number(variant.quantity) > 0 || variant.unitCost !== ''),
        ) ||
        [
          draft.values.vendorId,
          draft.values.vendorName,
          draft.values.vendorContactPerson,
          draft.values.vendorPhone,
          draft.values.vendorEmail,
          draft.values.vendorAddress,
          draft.values.invoiceNo,
          draft.values.declaredTotal,
          draft.values.extraCharge,
          draft.values.note,
        ].some((value) => value !== ''),
    },
  );

  // Picking base products only ever adds whole products; duplicates are
  // filtered out here as well as in the picker itself.
  const addProducts = (picked: Array<{ id: string; title: string; baseSku: string; imageUrl: string | null; categoryName: string; brandName: string | null; attributes: Array<{ attributeId: string; imagePriority: number }>; variants: Array<{ stockItemId: string; sku: string; label: string; chips: string[]; attributes: Array<{ attributeId: string; value: string }>; imageUrl: string | null; defaultUnitCost: string | null }> }>) => {
    setProducts((previous) => {
      const additions: DraftProduct[] = picked
        .filter((product) => !previous.some((existing) => existing.productId === product.id))
        .map((product) => ({
          productId: product.id,
          title: product.title,
          baseSku: product.baseSku,
          imageUrl: product.imageUrl,
          categoryName: product.categoryName,
          brandName: product.brandName,
          baseCost: '',
          variants: product.variants.map((variant) => ({
            stockItemId: variant.stockItemId,
            sku: variant.sku,
            label: variant.label,
            chips: variant.chips,
            attributes: variant.attributes,
            imageUrl: variant.imageUrl,
            defaultUnitCost: variant.defaultUnitCost,
            quantity: '',
            unitCost: '',
          })),
          attributes: product.attributes,
        }));
      // One shared order for the whole list regardless of click order: base
      // products by base SKU, variants by their generation attribute order.
      return sortPurchaseDraft([...previous, ...additions]);
    });
    setLineError(null);
  };

  const flatLines = React.useMemo<PurchaseLineInput[]>(
    () =>
      products.flatMap((product) =>
        product.variants
          .filter((variant) => Number(variant.quantity) > 0)
          .map((variant) => ({
            id: variant.lineId ?? null,
            stockItemId: variant.stockItemId,
            quantity: Number(variant.quantity),
            unitCost: variant.unitCost || null,
          })),
      ),
    [products],
  );

  const errorText = (value: string) => {
    if (!value) return null;
    return /^\d+(\.\d{1,2})?$/.test(value) ? null : 'Enter a valid number';
  };


  // Footer totals: quantity counts every unit; value only lines that carry a
  // cost, which the footer labels explicitly (spec 5, "Footer totals").
  const summary = React.useMemo(() => {
    const quantity = products.reduce((total, product) => total + productQuantity(product), 0);
    const value = products.reduce((total, product) => total + productValue(product), 0);
    const missingCost = products.some((product) =>
      product.variants.some((variant) => Number(variant.quantity) > 0 && variant.unitCost === ''),
    );
    return { quantity, value, missingCost };
  }, [products]);

  const totals = React.useMemo(() => {
    const goods = sum([String(summary.value)]);
    const extra = form.watch('extraCharge') || '0';
    const declared = form.watch('declaredTotal') || '';
    return { goods, extra, declared, total: goods.add(extra || '0') };
  }, [summary.value, form]);

  const submit = form.handleSubmit(async (values) => {
    setServerError(null);
    setLineError(null);
    if (!hasAnyQuantity(products)) {
      setLineError('Add at least one quantity');
      return;
    }
    if (products.some((product) => product.variants.some((variant) => errorText(variant.unitCost)))) {
      setLineError('Check the unit costs.');
      return;
    }
    setPending(true);
    if (initial) {
      /*
       * Policy §3.7: while the purchase is open, the ordered quantity of every
       * line can change — but never below what was already received or written
       * off. The store and the variant of a line stay fixed.
       */
      const belowHistory = products
        .flatMap((product) => product.variants)
        .find((variant) => Number(variant.quantity) > 0 && Number(variant.quantity) < (variant.minQuantity ?? 0));
      if (belowHistory) {
        setLineError(
          `${belowHistory.sku}: ordered quantity cannot be lower than the ${belowHistory.minQuantity} unit(s) already received or lost.`,
        );
        setPending(false);
        return;
      }
      const saved = await savePurchaseEditAction({
        purchaseId: initial.purchaseId,
        expectedVersion: initial.expectedVersion,
        header: {
          purchaseDate: values.purchaseDate,
          vendorId: values.vendorId || null,
          vendorName: values.vendorName || null,
          vendorContactPerson: values.vendorContactPerson || null,
          vendorPhone: values.vendorPhone || null,
          vendorEmail: values.vendorEmail || null,
          vendorAddress: values.vendorAddress || null,
          invoiceNo: values.invoiceNo || null,
          declaredTotal: values.declaredTotal || null,
          extraCharge: values.extraCharge || null,
          note: values.note || null,
        },
        lines: flatLines,
      });
      setPending(false);
      if (saved.ok) {
        toast.success(`Purchase ${initial.code} updated.`);
        router.push(`/purchases/${initial.purchaseId}`);
        router.refresh();
        return;
      }
      setServerError(saved.error);
      return;
    }
    const result = await createPurchaseAction({
      ...values,
      vendorId: values.vendorId || null,
      vendorName: values.vendorName || null,
      vendorContactPerson: values.vendorContactPerson || null,
      vendorPhone: values.vendorPhone || undefined,
      vendorEmail: values.vendorEmail || '',
      vendorAddress: values.vendorAddress || null,
      invoiceNo: values.invoiceNo || null,
      declaredTotal: values.declaredTotal || null,
      extraCharge: values.extraCharge || null,
      note: values.note || null,
      lines: flatLines,
      idempotencyKey: idempotencyKeyRef.current,
    });
    setPending(false);
    if (result.ok) {
      clearDraft();
      toast.success(`Purchase ${result.data.code} created.`);
      if (stayOnFormRef.current) {
        // Fresh form: nothing carried over, and the next submit is a new record.
        stayOnFormRef.current = false;
        form.reset({
          storeId: values.storeId,
          purchaseDate: toDateInputValue(new Date()),
          vendorId: '',
          vendorName: '',
          vendorContactPerson: '',
          vendorPhone: '',
          vendorEmail: '',
          vendorAddress: '',
          invoiceNo: '',
          declaredTotal: '',
          extraCharge: '',
          note: '',
        });
        setProducts([]);
        setLineError(null);
        nextIdempotencyKey();
        window.scrollTo({ top: 0, behavior: 'smooth' });
        return;
      }
      router.push('/purchases');
      router.refresh();
      return;
    }
    setServerError(result.error);
    if (result.fieldErrors?.lines) setLineError(result.fieldErrors.lines[0] ?? null);
    if (result.fieldErrors) {
      const fields: Record<string, string[]> = {};
      for (const [field, messages] of Object.entries(result.fieldErrors)) {
        if (field in form.getValues() && field !== 'lines') fields[field] = messages;
      }
      applyServerFieldErrors(form, fields, ['storeId', 'purchaseDate', 'vendorId', 'vendorName']);
    }
  }, focusOnInvalid(form));

  const onSubmit = submit;
  const onSaveAndCreateAnother = (event: React.MouseEvent) => {
    event.preventDefault();
    stayOnFormRef.current = true;
    void submit();
  };

  const formErrors = form.formState.errors;
  const lineIssue = Boolean(lineError) || products.length === 0;
  const detailIssue = Boolean(formErrors.storeId || formErrors.purchaseDate || formErrors.vendorId || formErrors.vendorName);
  const stages: FormStage[] = [
    { id: 'stage-details', label: 'Details', hint: 'Store, vendor & date', done: Boolean(storeId), error: detailIssue },
    { id: 'stage-products', label: 'Products', hint: `${products.length} item${products.length === 1 ? '' : 's'}`, done: products.length > 0, error: lineIssue },
    { id: 'stage-totals', label: 'Review', hint: 'Totals & save', done: false, error: Boolean(serverError) },
  ];
  const errorEntries = Object.entries(formErrors).filter(([, value]) => Boolean(value));

  return (
    <form onSubmit={onSubmit} className={`grid gap-5 lg:grid-cols-[1fr_340px] ${FORM_ACTION_BAR_SPACE}`} noValidate>
      <div className="space-y-5 lg:col-span-2">
        <FormStages stages={stages} />
      </div>
      <div className="space-y-5">
        <FormErrorSummary
          count={errorEntries.length + (lineError ? 1 : 0)}
          fields={errorEntries.map(([field]) => ({ name: field, label: field.replace(/([A-Z])/g, ' $1').replace(/^./, (c) => c.toUpperCase()) }))}
          onFieldClick={focusField}
        />
        {serverError ? <FormBanner title={initial ? 'Could not update purchase' : 'Could not save purchase'} description={serverError} /> : null}
        {initial?.hasReceipts ? (
          <FormBanner
            tone="info"
            title="Received, lost and extra quantities are locked"
            description="Stock has already arrived for this purchase. You can correct an ordered quantity (never below received + lost) and change the header, but the receipt history itself is never rewritten — correct it from the purchase page."
          />
        ) : null}
        {hasDraft ? (
          <FormBanner
            tone="info"
            title="Draft restored"
            description={
              <span>
                Unsaved entries from this browser were recovered. <button type="button" data-mobile-compact className="underline" onClick={() => { clearDraft(); form.reset(); setProducts([]); }}>Discard draft</button>
              </span>
            }
          />
        ) : null}
        <Card id="stage-details" className="scroll-mt-32">
          <CardHeader>
            <CardTitle className="text-base">1. Purchase details</CardTitle>
          </CardHeader>
          <CardContent>
          <FieldRow className="gap-4">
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
              id="vendorId"
              label="Vendor"
              description="Picks from the vendor directory; the purchase keeps its own copy of these details."
            >
              <Select
                value={form.watch('vendorId') || 'none'}
                onValueChange={(value) => {
                  const picked = suppliers.find((supplier) => supplier.id === value);
                  form.setValue('vendorId', picked ? picked.id : '');
                  if (picked) {
                    form.setValue('vendorName', picked.name);
                    form.setValue('vendorContactPerson', picked.contactPerson ?? '');
                    form.setValue('vendorPhone', picked.phone ?? '');
                  }
                }}
              >
                <SelectTrigger id="vendorId">
                  <SelectValue placeholder="Choose a vendor" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">No vendor record</SelectItem>
                  {suppliers.map((supplier) => (
                    <SelectItem key={supplier.id} value={supplier.id}>
                      {supplier.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </FormField>
            <FormField id="vendorName" label="Vendor name on this purchase">
              <Input id="vendorName" {...form.register('vendorName')} />
            </FormField>
            <FormField id="vendorContactPerson" label="Contact person">
              <Input id="vendorContactPerson" {...form.register('vendorContactPerson')} />
            </FormField>
            <FormField id="vendorPhone" label="Vendor phone" error={form.formState.errors.vendorPhone?.message}>
              <Input id="vendorPhone" inputMode="tel" {...form.register('vendorPhone')} />
            </FormField>
            <FormField id="invoiceNo" label="Vendor invoice no.">
              <Input id="invoiceNo" {...form.register('invoiceNo')} />
            </FormField>
            <FormField id="vendorEmail" label="Vendor email" className="col-span-full" error={form.formState.errors.vendorEmail?.message}>
              <Input id="vendorEmail" type="email" {...form.register('vendorEmail')} />
            </FormField>
            <FormField id="vendorAddress" label="Vendor address" className="col-span-full">
              <Input id="vendorAddress" {...form.register('vendorAddress')} />
            </FormField>
            <FormField id="note" label="Internal note" className="col-span-full">
              <Textarea id="note" rows={2} {...form.register('note')} />
            </FormField>
          </FieldRow>
        </CardContent>
        </Card>

        <Card id="stage-products" className="scroll-mt-32">
          <CardHeader className="flex-row items-center justify-between gap-2">
            <CardTitle className="text-base">2. Products</CardTitle>
            <Button type="button" size="sm" variant="outline" onClick={() => setPickerOpen(true)}>
              <PackagePlus className="size-4" /> Add products
            </Button>
          </CardHeader>
          <CardContent className="space-y-3">
            {lineError ? (
              <p className="text-xs font-medium text-destructive" role="alert">
                {lineError}
              </p>
            ) : null}
            {initial ? (
              <PurchaseProductList
                products={products}
                onChange={setProducts}
                showCosts={showCosts}
                lockCommittedLines={initial.hasReceipts}
              />
            ) : (
              <PurchaseProductList products={products} onChange={setProducts} showCosts={showCosts} />
            )}
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-muted/20 px-3 py-2 text-sm">
              <span>
                <span className="font-medium tabular-nums">{summary.quantity}</span> units
              </span>
              {showCosts ? (
                <span className="text-right">
                  <span className="font-medium tabular-nums">{formatMoney(summary.value)}</span>
                  <span className="block text-xs text-muted-foreground">Excludes lines without cost</span>
                </span>
              ) : null}
            </div>
          </CardContent>
        </Card>
      </div>

      <PurchaseProductPicker
        open={pickerOpen}
        onOpenChange={setPickerOpen}
        existingProductIds={products.map((product) => product.productId)}
        categories={categories}
        brands={brands}
        onConfirm={addProducts}
      />

      <div className="space-y-5">
        <Card id="stage-totals" className="scroll-mt-32">
          <CardHeader>
            <CardTitle className="text-base">3. Totals</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3 text-sm">
            {showCosts ? (
              <>
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Estimated value</span>
                  <span className="tabular-nums">{formatMoney(totals.goods)}</span>
                </div>
                {summary.missingCost ? (
                  <p className="text-xs text-muted-foreground">Excludes lines without cost.</p>
                ) : null}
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
              Ordered units sit in In air at the purchase&apos;s store; only a receipt moves them Available. Quantity beyond the order is recorded as extra received once every ordered unit has arrived.
            </p>
          </CardContent>
        </Card>
        <div className="hidden flex-col gap-2 lg:flex">
          {initial ? (
            <Button type="submit" loading={pending}>
              <Save className="size-4" /> Save changes
            </Button>
          ) : (
            <>
              <Button type="submit" loading={pending}>
                <Save className="size-4" /> Save purchase
              </Button>
              <Button type="button" variant="outline" disabled={pending} onClick={onSaveAndCreateAnother}>
                <SaveAll className="size-4" /> Save &amp; create another
              </Button>
            </>
          )}
          <Button type="button" variant="ghost" onClick={() => router.back()}>
            Cancel
          </Button>
        </div>
      </div>

      {/*
       * A purchase is lines, vendor, delivery and totals — long enough that its
       * submit button fell below the fold on a phone. Same actions, in reach.
       */}
      <MobileFormActions>
        <Button type="button" variant="outline" onClick={() => router.back()} className="shrink-0">
          Cancel
        </Button>
        {!initial ? (
          <Button
            type="button"
            variant="secondary"
            size="icon"
            disabled={pending}
            onClick={onSaveAndCreateAnother}
            title="Save and create another purchase"
            aria-label="Save and create another purchase"
            className="shrink-0"
          >
            <SaveAll className="size-4" />
          </Button>
        ) : null}
        <Button type="submit" loading={pending} className="min-w-0 flex-1">
          <Save className="size-4" /> {initial ? 'Save changes' : 'Save purchase'}
        </Button>
      </MobileFormActions>
    </form>
  );
}
