'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { toast } from 'sonner';
import { ShoppingBag } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { FormField } from '@/components/shared/form-field';
import { FormBanner } from '@/components/shared/form-banner';
import { CustomerPanel } from '@/features/orders/components/customer-panel';
import { OrderLineEditor, type OrderDraftLine } from '@/features/orders/components/order-line-editor';
import { createOrderAction, updateOrderAction } from '@/features/orders/actions';
import type { CustomerMatch } from '@/features/customers/service';
import { formatMoney, dec } from '@/lib/money';
import { toDateInputValue } from '@/lib/dates';
import { useLocalDraft } from '@/lib/use-local-draft';
import { priceOrder } from '@/features/orders/pricing';

const formSchema = z.object({
  storeId: z.string().min(1, 'Choose a store'),
  channel: z.enum(['FACEBOOK', 'IN_STORE', 'OTHER']),
  orderDate: z.string().min(1),
  deliveryCharge: z.string(),
  orderDiscountType: z.enum(['FIXED', 'PERCENT']),
  orderDiscountValue: z.string(),
  amountPaid: z.string(),
  internalNote: z.string(),
});
type FormValues = z.infer<typeof formSchema>;

const CHANNELS = [
  { value: 'FACEBOOK', label: 'Facebook' },
  { value: 'IN_STORE', label: 'In store' },
  { value: 'OTHER', label: 'Other' },
] as const;

export type OrderFormInitial = {
  orderId: string;
  code: string;
  expectedVersion: number;
  orderDate: string;
  channel: 'FACEBOOK' | 'IN_STORE' | 'OTHER';
  deliveryCharge: string;
  orderDiscountType: 'FIXED' | 'PERCENT' | null;
  orderDiscountValue: string;
  internalNote: string;
  customer: { id: string | null; name: string; phone: string; altPhone: string; address: string; district: string; upazila: string; note: string };
  lines: OrderDraftLine[];
};

export function OrderForm({
  stores,
  activeStoreId,
  initial,
}: {
  stores: Array<{ id: string; name: string }>;
  activeStoreId: string;
  /** Present when editing an existing order instead of creating one. */
  initial?: OrderFormInitial;
}) {
  const router = useRouter();
  const isEdit = Boolean(initial);
  const [lines, setLines] = React.useState<OrderDraftLine[]>(initial?.lines ?? []);
  const [customer, setCustomer] = React.useState({
    id: (initial?.customer.id ?? null) as string | null,
    name: initial?.customer.name ?? '',
    phone: initial?.customer.phone ?? '',
    altPhone: initial?.customer.altPhone ?? '',
    address: initial?.customer.address ?? '',
    district: initial?.customer.district ?? '',
    upazila: initial?.customer.upazila ?? '',
    note: initial?.customer.note ?? '',
    saveCustomer: true,
  });
  const [errors, setErrors] = React.useState<Record<string, string>>({});
  const [serverError, setServerError] = React.useState<string | null>(null);
  const [pending, setPending] = React.useState(false);
  const [idempotencyKey] = React.useState(() => (typeof crypto !== 'undefined' ? crypto.randomUUID() : String(Date.now())));
  const form = useForm<FormValues>({
    resolver: zodResolver(formSchema),
    defaultValues: {
      storeId: activeStoreId || stores[0]?.id || '',
      channel: initial?.channel ?? 'FACEBOOK',
      orderDate: initial?.orderDate ?? toDateInputValue(new Date()),
      deliveryCharge: initial?.deliveryCharge ?? '',
      orderDiscountType: initial?.orderDiscountType ?? 'FIXED',
      orderDiscountValue: initial?.orderDiscountValue ?? '',
      amountPaid: '',
      internalNote: initial?.internalNote ?? '',
    },
  });
  const storeId = form.watch('storeId');

  const draft = React.useMemo(
    () => ({ values: form.watch(), lines, customer }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [form.watch(), lines, customer],
  );
  // Draft autosave is a create-only safety net: restoring browser leftovers into
  // an edit form would silently replace the stored order when it is saved.
  const { clear: clearDraft, hasDraft } = useLocalDraft('bms-order-draft', draft, (saved) => {
    if (!saved) return;
    if (Array.isArray(saved.lines)) setLines(saved.lines);
    if (saved.customer) setCustomer(saved.customer);
    if (saved.values) form.reset(saved.values);
  });

  const totals = React.useMemo(
    () =>
      priceOrder({
        lines: lines.map((line) => ({
          quantity: Number(line.quantity) || 0,
          unitPrice: line.unitPrice || '0',
          discountType: line.discountValue ? line.discountType : null,
          discountValue: line.discountValue || null,
        })),
        deliveryCharge: form.watch('deliveryCharge') || 0,
        orderDiscountType: form.watch('orderDiscountValue') ? form.watch('orderDiscountType') : null,
        orderDiscountValue: form.watch('orderDiscountValue') || null,
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [lines, form.watch('deliveryCharge'), form.watch('orderDiscountValue'), form.watch('orderDiscountType')],
  );

  const pickCustomer = (match: CustomerMatch) => {
    setCustomer({
      id: match.id,
      name: match.name,
      phone: match.primaryPhone ?? customer.phone,
      altPhone: match.altPhone ?? '',
      address: match.defaultAddress?.addressLine ?? '',
      district: match.defaultAddress?.district ?? '',
      upazila: match.defaultAddress?.upazila ?? '',
      note: '',
      saveCustomer: true,
    });
  };

  const validate = (): boolean => {
    const next: Record<string, string> = {};
    if (lines.length === 0) next.lines = 'Add at least one item.';
    for (const line of lines) {
      if (!Number.isInteger(Number(line.quantity)) || Number(line.quantity) <= 0) next.lines = 'Every line needs a whole quantity above zero.';
      if (!/^\d+(\.\d{1,2})?$/.test(line.unitPrice)) next.lines = 'Enter a valid unit price for every line.';
      if (line.discountValue && !/^\d+(\.\d{1,2})?$/.test(line.discountValue)) next.lines = 'Enter a valid discount amount.';
    }
    if (customer.name.trim().length < 2) next.customerName = 'Enter the customer name';
    if (!/^01[3-9]\d{8}$/.test(customer.phone.replace(/[^\d]/g, '').replace(/^880/, '0'))) {
      next.customerPhone = 'Enter a valid mobile number (01XXXXXXXXX)';
    }
    if (customer.address.trim().length < 3) next.deliveryAddress = 'Enter the delivery address';
    if (customer.district.trim().length < 2) next.deliveryDistrict = 'Enter the district';
    setErrors(next);
    return Object.keys(next).length === 0;
  };

  const onSubmit = form.handleSubmit(async (values) => {
    setServerError(null);
    if (!validate()) return;
    if (totals.customerCollectable.lessThan(0)) {
      setServerError('Discounts cannot make the order total negative.');
      return;
    }
    if (values.amountPaid && dec(values.amountPaid).greaterThan(totals.customerCollectable)) {
      setServerError('Amount paid cannot exceed what the customer must pay.');
      return;
    }
    const shared = {
      customerName: customer.name.trim(),
      customerPhone: customer.phone.trim(),
      customerAltPhone: customer.altPhone.trim() || null,
      deliveryAddress: customer.address.trim(),
      deliveryDistrict: customer.district.trim(),
      deliveryUpazila: customer.upazila.trim() || null,
      deliveryNote: customer.note.trim() || null,
      internalNote: values.internalNote.trim() || null,
      lines: lines.map((line) => ({
        stockItemId: line.stockItemId,
        quantity: Number(line.quantity),
        unitPrice: line.unitPrice,
        discountType: line.discountValue ? line.discountType : null,
        discountValue: line.discountValue || null,
      })),
      deliveryCharge: values.deliveryCharge || null,
      orderDiscountType: values.orderDiscountValue ? values.orderDiscountType : null,
      orderDiscountValue: values.orderDiscountValue || null,
    };
    setPending(true);
    const result = initial
      ? await updateOrderAction({
          ...shared,
          orderId: initial.orderId,
          expectedVersion: initial.expectedVersion,
          idempotencyKey: `${idempotencyKey}-edit-${initial.expectedVersion}`,
        })
      : await createOrderAction({
          ...shared,
          storeId: values.storeId,
          channel: values.channel,
          orderDate: values.orderDate,
          customerId: customer.id,
          saveCustomer: customer.id ? false : customer.saveCustomer,
          amountPaid: values.amountPaid || null,
          idempotencyKey,
        });
    setPending(false);
    if (result.ok) {
      clearDraft();
      if (initial) {
        toast.success(`Order ${initial.code} updated.`);
        router.push(`/orders/${initial.orderId}`);
      } else {
        const created = result.data as { id: string; code: string };
        toast.success(`Order ${created.code} created and stock reserved.`);
        router.push(`/orders/${created.id}`);
      }
      router.refresh();
      return;
    }
    setServerError(result.error);
    if (result.fieldErrors) {
      const mapped: Record<string, string> = {};
      for (const [field, messages] of Object.entries(result.fieldErrors)) mapped[field] = messages[0] ?? '';
      setErrors(mapped);
    }
  });

  return (
    <form onSubmit={onSubmit} className="grid gap-5 lg:grid-cols-[1fr_360px]" noValidate>
      <div className="space-y-5">
        {serverError ? <FormBanner title={isEdit ? 'Could not update order' : 'Could not create order'} description={serverError} /> : null}
        {hasDraft && !isEdit ? (
          <FormBanner
            tone="info"
            title="Draft restored"
            description={
              <span>
                Unsaved entries from this browser were recovered.{' '}
                <button
                  type="button"
                  className="underline"
                  onClick={() => {
                    clearDraft();
                    form.reset();
                    setLines([]);
                    setCustomer({ id: null, name: '', phone: '', altPhone: '', address: '', district: '', upazila: '', note: '', saveCustomer: true });
                  }}
                >
                  Discard draft
                </button>
              </span>
            }
          />
        ) : null}
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Order setup</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-4 sm:grid-cols-3">
            <FormField
              id="storeId"
              label="Store"
              required
              description={isEdit ? 'An order cannot move between stores once stock is reserved.' : 'Reserves stock from this store.'}
            >
              <Select value={storeId} onValueChange={(value) => form.setValue('storeId', value)} disabled={isEdit || stores.length <= 1}>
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
            <FormField id="channel" label="Channel" required>
              <Select value={form.watch('channel')} onValueChange={(value) => form.setValue('channel', value as FormValues['channel'])}>
                <SelectTrigger id="channel">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {CHANNELS.map((channel) => (
                    <SelectItem key={channel.value} value={channel.value}>
                      {channel.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </FormField>
            <FormField id="orderDate" label="Order date" required>
              <Input id="orderDate" type="date" {...form.register('orderDate')} />
            </FormField>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">Customer & delivery</CardTitle>
          </CardHeader>
          <CardContent>
            <CustomerPanel
              name={customer.name}
              phone={customer.phone}
              altPhone={customer.altPhone}
              address={customer.address}
              district={customer.district}
              upazila={customer.upazila}
              note={customer.note}
              errors={errors}
              onChange={(field, value) => {
                const map: Record<string, keyof typeof customer> = {
                  customerName: 'name',
                  customerPhone: 'phone',
                  customerAltPhone: 'altPhone',
                  deliveryAddress: 'address',
                  deliveryDistrict: 'district',
                  deliveryUpazila: 'upazila',
                  deliveryNote: 'note',
                };
                setCustomer((previous) => ({ ...previous, [map[field] ?? 'note']: value }));
              }}
              onPick={pickCustomer}
              customerId={customer.id}
              onClearCustomer={() => setCustomer((previous) => ({ ...previous, id: null }))}
              saveCustomer={customer.saveCustomer}
              onSaveCustomerChange={(value) => setCustomer((previous) => ({ ...previous, saveCustomer: value }))}
            />
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">Items</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2">
            <OrderLineEditor storeId={storeId} lines={lines} onChange={(next) => { setLines(next); setErrors((previous) => ({ ...previous, lines: '' })); }} />
            {errors.lines ? (
              <p className="text-xs font-medium text-destructive" role="alert">
                {errors.lines}
              </p>
            ) : null}
          </CardContent>
        </Card>
      </div>

      <div className="space-y-4 lg:sticky lg:top-20 lg:self-start">
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Payment summary</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3 text-sm">
            <div className="flex justify-between">
              <span className="text-muted-foreground">Items gross</span>
              <span className="tabular-nums">{formatMoney(totals.grossAmount)}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-muted-foreground">Line discounts</span>
              <span className="tabular-nums">−{formatMoney(totals.lineDiscountTotal)}</span>
            </div>
            <FormField id="deliveryCharge" label="Delivery charge (৳)">
              <Input id="deliveryCharge" inputMode="decimal" className="text-right tabular-nums" {...form.register('deliveryCharge')} />
            </FormField>
            <div className="grid grid-cols-2 gap-2">
              <FormField id="orderDiscountType" label="Order discount">
                <Select value={form.watch('orderDiscountType')} onValueChange={(value) => form.setValue('orderDiscountType', value as 'FIXED' | 'PERCENT')}>
                  <SelectTrigger id="orderDiscountType">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="FIXED">৳ off</SelectItem>
                    <SelectItem value="PERCENT">% off</SelectItem>
                  </SelectContent>
                </Select>
              </FormField>
              <FormField id="orderDiscountValue" label="Amount">
                <Input id="orderDiscountValue" inputMode="decimal" className="text-right tabular-nums" {...form.register('orderDiscountValue')} />
              </FormField>
            </div>
            {totals.orderDiscountAmount.greaterThan(0) ? (
              <div className="flex justify-between text-muted-foreground">
                <span>Order discount</span>
                <span className="tabular-nums">−{formatMoney(totals.orderDiscountAmount)}</span>
              </div>
            ) : null}
            <div className="flex justify-between border-t pt-2 text-base font-semibold">
              <span>Customer pays</span>
              <span className="tabular-nums">{formatMoney(totals.customerCollectable)}</span>
            </div>
            <FormField id="amountPaid" label="Advance / already paid (৳)" hint="Cannot exceed the amount payable.">
              <Input id="amountPaid" inputMode="decimal" className="text-right tabular-nums" {...form.register('amountPaid')} />
            </FormField>
            <FormField id="internalNote" label="Internal note">
              <Textarea id="internalNote" rows={2} {...form.register('internalNote')} />
            </FormField>
          </CardContent>
        </Card>
        <div className="flex flex-col gap-2">
          <Button type="submit" loading={pending}>
            {!pending ? <ShoppingBag className="size-4" /> : null} {isEdit ? 'Save changes' : 'Create order'}
          </Button>
          <p className="text-center text-xs text-muted-foreground">
            {isEdit
              ? 'Saving re-prices the lines and reconciles stock reservations. Courier booking stays a separate step.'
              : 'Creating an order reserves stock. It does not book a courier — that is a separate step.'}
          </p>
          <Button type="button" variant="outline" onClick={() => router.back()}>
            Cancel
          </Button>
        </div>
      </div>
    </form>
  );
}
