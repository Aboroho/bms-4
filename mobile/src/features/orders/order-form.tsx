import { useMemo, useState } from 'react';
import { KeyboardAvoidingView, Platform, Pressable, ScrollView, View } from 'react-native';
import { router } from 'expo-router';
import { useFieldArray, useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { Plus, Search, Trash2, UserSearch } from 'lucide-react-native';
import { ApiError, apiAction } from '@/api/client';
import { addMoney, formatMoney, isValidAmount, lineNet, moneyToInput, orderTotal } from '@/lib';
import { todayBusinessDate } from '@/lib/dates';
import { DISTRICT_OPTIONS } from '@/lib/geo';
import { newIdempotencyKey } from '@/lib/id';
import { useCreateOrder, useUpdateOrder } from '@/features/orders/api';
import { usePickerAvailability } from '@/features/pickers/api';
import { useStoreContext } from '@/features/stores/api';
import type { CustomerMatch, OrderDetail } from '@/api/types';
import { ProductPickerSheet, type PickedItem } from '@/components/shared/product-picker';
import { Button, IconButton, UText } from '@/components/ui/primitives';
import { Checkbox, Field, Input, Select, Textarea } from '@/components/ui/inputs';
import { Badge, Sheet, Spinner } from '@/components/ui/overlays';
import { SectionCard } from '@/components/shared/layout';

/* ------------------------------------------------------------- schema */

const moneyField = z
  .string()
  .refine((value) => value === '' || isValidAmount(value), 'Enter a valid amount (up to 2 decimals)');

const lineSchema = z.object({
  stockItemId: z.string().min(1),
  quantity: z.number().int().positive('Must be greater than zero'),
  unitPrice: z.string().regex(/^\d+(\.\d{1,2})?$/, 'Enter a valid price'),
  discountType: z.enum(['FIXED', 'PERCENT']).nullable(),
  discountValue: moneyField,
  title: z.string(),
  sku: z.string(),
  lineId: z.string().optional(),
  imageUrl: z.string().nullable().optional(),
});

const orderFormSchema = z
  .object({
    channel: z.enum(['FACEBOOK', 'IN_STORE', 'OTHER']),
    orderDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Enter a valid date'),
    initialStatus: z.enum(['PENDING', 'PRE_ORDER', 'ON_HOLD']),
    customerName: z.string().max(150),
    customerPhone: z.string(),
    customerAltPhone: z.string(),
    saveCustomer: z.boolean(),
    deliveryAddress: z.string().max(500),
    deliveryDistrict: z.string(),
    deliveryUpazila: z.string().max(100),
    deliveryNote: z.string().max(500),
    internalNote: z.string().max(1000),
    courierNote: z.string().max(500),
    deliveryCharge: moneyField,
    orderDiscountType: z.enum(['FIXED', 'PERCENT']).nullable(),
    orderDiscountValue: moneyField,
    amountPaid: moneyField,
    reason: z.string().max(500),
    lines: z.array(lineSchema).min(1, 'Add at least one item'),
  })
  .superRefine((value, ctx) => {
    // Mirrors the backend's channel rules: only counter sales may skip
    // customer and delivery details.
    if (value.channel === 'IN_STORE') return;
    if (value.customerName.trim().length < 2) {
      ctx.addIssue({ code: 'custom', path: ['customerName'], message: 'Enter the customer name' });
    }
    if (value.customerPhone.trim() && !/^01[3-9]\d{8}$/.test(value.customerPhone.trim().replace(/[\s-]/g, ''))) {
      ctx.addIssue({ code: 'custom', path: ['customerPhone'], message: 'Enter a valid BD mobile number' });
    }
    if (value.deliveryAddress.trim().length < 3) {
      ctx.addIssue({ code: 'custom', path: ['deliveryAddress'], message: 'Enter the delivery address' });
    }
    if (value.deliveryDistrict.trim().length < 2) {
      ctx.addIssue({ code: 'custom', path: ['deliveryDistrict'], message: 'Choose the district' });
    }
    if (value.orderDiscountType && !isValidAmount(value.orderDiscountValue, { required: true })) {
      ctx.addIssue({ code: 'custom', path: ['orderDiscountValue'], message: 'Enter the discount value' });
    }
    for (const [index, line] of value.lines.entries()) {
      if (line.discountType && !isValidAmount(line.discountValue, { required: true })) {
        ctx.addIssue({ code: 'custom', path: ['lines', index, 'discountValue'], message: 'Enter the discount value' });
      }
      if (line.discountType === 'PERCENT' && Number(line.discountValue) > 100) {
        ctx.addIssue({ code: 'custom', path: ['lines', index, 'discountValue'], message: 'Max 100%' });
      }
    }
  });

type OrderFormValues = z.infer<typeof orderFormSchema>;

/* ------------------------------------------------------------- component */

export function OrderForm({ mode, order }: { mode: 'create' | 'edit'; order?: OrderDetail }) {
  const storeContext = useStoreContext();
  const createOrder = useCreateOrder();
  const updateOrder = useUpdateOrder(order?.id ?? '');
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [customerSearchOpen, setCustomerSearchOpen] = useState(false);
  const [customerQuery, setCustomerQuery] = useState('');
  const [customerResults, setCustomerResults] = useState<CustomerMatch[] | null>(null);
  const [searching, setSearching] = useState(false);

  const initialValues: OrderFormValues = useMemo(() => {
    if (order) {
      return {
        channel: order.channel,
        orderDate: (order.orderDate ?? todayBusinessDate()).slice(0, 10),
        initialStatus: 'PENDING',
        customerName: order.customerName ?? '',
        customerPhone: order.customerPhone ?? '',
        customerAltPhone: order.customerAltPhone ?? '',
        saveCustomer: false,
        deliveryAddress: order.deliveryAddress ?? '',
        deliveryDistrict: order.deliveryDistrict ?? '',
        deliveryUpazila: order.deliveryUpazila ?? '',
        deliveryNote: order.deliveryNote ?? '',
        internalNote: order.internalNote ?? '',
        courierNote: order.courierNote ?? '',
        deliveryCharge: moneyToInput(order.deliveryCharge),
        orderDiscountType: order.orderDiscountType ?? null,
        orderDiscountValue: moneyToInput(order.orderDiscountValue),
        amountPaid: moneyToInput(order.amountPaid),
        reason: '',
        lines: order.lines.map((line) => ({
          stockItemId: line.stockItemId,
          quantity: line.quantity,
          unitPrice: line.unitPrice,
          discountType: line.discountType ?? null,
          discountValue: moneyToInput(line.discountValue),
          title: line.productTitle,
          sku: line.sku,
          lineId: line.id,
          imageUrl: line.imageUrl ?? null,
        })),
      };
    }
    return {
      channel: 'FACEBOOK',
      orderDate: todayBusinessDate(),
      initialStatus: 'PENDING',
      customerName: '',
      customerPhone: '',
      customerAltPhone: '',
      saveCustomer: true,
      deliveryAddress: '',
      deliveryDistrict: '',
      deliveryUpazila: '',
      deliveryNote: '',
      internalNote: '',
      courierNote: '',
      deliveryCharge: '',
      orderDiscountType: null,
      orderDiscountValue: '',
      amountPaid: '',
      reason: '',
      lines: [],
    };
  }, [order]);

  const {
    control,
    handleSubmit,
    register,
    watch,
    setValue,
    getValues,
    formState: { errors, isSubmitting },
  } = useForm<OrderFormValues>({
    resolver: zodResolver(orderFormSchema),
    defaultValues: initialValues,
    mode: 'onBlur',
  });

  const { fields, append, remove } = useFieldArray({ control, name: 'lines' });
  const lines = watch('lines');
  const channel = watch('channel');

  const stockItemIds = useMemo(() => lines.map((line) => line.stockItemId), [lines]);
  const availability = usePickerAvailability(stockItemIds, mode === 'create' || order != null);

  const totals = useMemo(() => {
    const watchLines = watch('lines');
    return orderTotal(
      watchLines.map((line) => ({
        quantity: Number(line.quantity) || 0,
        unitPrice: line.unitPrice || '0',
        discountType: line.discountType,
        discountValue: line.discountValue || null,
      })),
      watch('deliveryCharge') || '0',
      watch('orderDiscountType'),
      watch('orderDiscountValue') || null,
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lines, watch('deliveryCharge'), watch('orderDiscountType'), watch('orderDiscountValue')]);

  const addLine = (item: PickedItem) => {
    const existing = getValues('lines').find((line) => line.stockItemId === item.stockItemId);
    if (existing) {
      // Combine duplicates instead of creating a second line for the same SKU.
      const index = getValues('lines').findIndex((line) => line.stockItemId === item.stockItemId);
      setValue(`lines.${index}.quantity`, Number(existing.quantity) + 1, { shouldDirty: true });
      return;
    }
    append({
      stockItemId: item.stockItemId,
      quantity: 1,
      unitPrice: item.unitPrice,
      discountType: null,
      discountValue: '',
      title: item.title,
      sku: item.sku,
      imageUrl: item.imageUrl ?? null,
    });
  };

  const searchCustomers = async () => {
    if (customerQuery.trim().length < 2) return;
    setSearching(true);
    try {
      const results = await apiAction<CustomerMatch[]>('customers/search', { query: customerQuery.trim() });
      setCustomerResults(results);
    } catch (error) {
      setCustomerResults([]);
    } finally {
      setSearching(false);
    }
  };

  const pickCustomer = (customer: CustomerMatch) => {
    setValue('customerName', customer.name, { shouldDirty: true });
    setValue('customerPhone', customer.primaryPhone ?? '', { shouldDirty: true });
    if (customer.altPhone) setValue('customerAltPhone', customer.altPhone, { shouldDirty: true });
    const address = customer.addresses?.find((entry) => entry.isDefault) ?? customer.addresses?.[0];
    if (address?.addressLine) setValue('deliveryAddress', address.addressLine, { shouldDirty: true });
    if (address?.district) setValue('deliveryDistrict', address.district, { shouldDirty: true });
    if (address?.upazila) setValue('deliveryUpazila', address.upazila, { shouldDirty: true });
    setCustomerSearchOpen(false);
    setCustomerResults(null);
    setCustomerQuery('');
  };

  const onSubmit = handleSubmit(async (values) => {
    setSubmitError(null);
    try {
      if (mode === 'create') {
        const result = await createOrder.mutateAsync({
          storeId: storeContext.activeStoreId ?? '',
          channel: values.channel,
          orderDate: values.orderDate,
          customerName: values.customerName.trim(),
          customerPhone: values.customerPhone.trim(),
          customerAltPhone: values.customerAltPhone.trim() || null,
          saveCustomer: values.saveCustomer,
          deliveryAddress: values.deliveryAddress.trim(),
          deliveryDistrict: values.deliveryDistrict.trim(),
          deliveryUpazila: values.deliveryUpazila.trim() || null,
          deliveryNote: values.deliveryNote.trim() || null,
          internalNote: values.internalNote.trim() || null,
          courierNote: values.courierNote.trim() || null,
          deliveryCharge: values.deliveryCharge || null,
          orderDiscountType: values.orderDiscountType ?? null,
          orderDiscountValue: values.orderDiscountValue || null,
          amountPaid: values.amountPaid || null,
          initialStatus: values.channel === 'IN_STORE' ? undefined : values.initialStatus,
          lines: values.lines.map((line) => ({
            stockItemId: line.stockItemId,
            quantity: line.quantity,
            unitPrice: line.unitPrice,
            discountType: line.discountType ?? null,
            discountValue: line.discountValue || null,
          })),
          idempotencyKey: newIdempotencyKey('order'),
        });
        router.replace({ pathname: '/orders/[id]', params: { id: result.id } } as never);
      } else if (order) {
        await updateOrder.mutateAsync({
          expectedVersion: order.version,
          customerName: values.customerName.trim(),
          customerPhone: values.customerPhone.trim(),
          customerAltPhone: values.customerAltPhone.trim() || null,
          deliveryAddress: values.deliveryAddress.trim(),
          deliveryDistrict: values.deliveryDistrict.trim(),
          deliveryUpazila: values.deliveryUpazila.trim() || null,
          deliveryNote: values.deliveryNote.trim() || null,
          internalNote: values.internalNote.trim() || null,
          courierNote: values.courierNote.trim() || null,
          deliveryCharge: values.deliveryCharge || null,
          orderDiscountType: values.orderDiscountType ?? null,
          orderDiscountValue: values.orderDiscountValue || null,
          reason: values.reason.trim() || null,
          lines: values.lines.map((line) => ({
            id: line.lineId,
            stockItemId: line.stockItemId,
            quantity: line.quantity,
            unitPrice: line.unitPrice,
            discountType: line.discountType ?? null,
            discountValue: line.discountValue || null,
          })),
          idempotencyKey: newIdempotencyKey('order-edit'),
        });
        router.back();
      }
    } catch (error) {
      if (error instanceof ApiError) {
        const firstField = error.fieldErrors ? Object.values(error.fieldErrors)[0]?.[0] : undefined;
        setSubmitError(firstField ? `${error.message} — ${firstField}` : error.message);
      } else {
        setSubmitError('Could not save the order.');
      }
    }
  });

  const fieldError = (name: keyof OrderFormValues) =>
    errors[name]?.message as string | undefined;

  return (
    <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} className="flex-1">
      <ScrollView contentContainerStyle={{ padding: 16, gap: 12, paddingBottom: 140 }} keyboardShouldPersistTaps="handled">
        {submitError && (
          <View className="rounded-xl border border-destructive/40 bg-[#FEF3F2] px-4 py-3">
            <UText className="text-destructive text-sm">{submitError}</UText>
          </View>
        )}

        {/* Sale info */}
        <SectionCard title="Sale info">
          <Field label="Channel" required>
            <View className="flex-row gap-2">
              {(['FACEBOOK', 'IN_STORE', 'OTHER'] as const).map((value) => (
                <Pressable
                  key={value}
                  onPress={() => setValue('channel', value, { shouldDirty: true })}
                  className={`flex-1 rounded-xl border px-3 py-2.5 items-center ${channel === value ? 'bg-primary border-primary' : 'bg-card border-border'}`}
                >
                  <UText className={`text-xs font-semibold ${channel === value ? 'text-primary-foreground' : 'text-muted-foreground'}`}>
                    {value === 'IN_STORE' ? 'In store' : value === 'FACEBOOK' ? 'Facebook' : 'Other'}
                  </UText>
                </Pressable>
              ))}
            </View>
          </Field>
          {mode === 'create' && (
            <Field label="Store" required>
              <Select
                value={storeContext.activeStoreId}
                onChange={(value) => storeContext.setActiveStore(value)}
                options={storeContext.stores.map((store) => ({ value: store.id, label: store.name }))}
                disabled={storeContext.stores.length <= 1}
              />
            </Field>
          )}
          <Field label="Order date" required error={fieldError('orderDate')}>
            <Input value={watch('orderDate')} onChangeText={(value) => setValue('orderDate', value.trim())} placeholder="YYYY-MM-DD" keyboardType="numbers-and-punctuation" />
          </Field>
          {mode === 'create' && channel !== 'IN_STORE' && (
            <Field label="Opening status" hint="Pre-orders do not reserve stock. On hold pauses the normal queue.">
              <View className="flex-row gap-2">
                {(['PENDING', 'PRE_ORDER', 'ON_HOLD'] as const).map((value) => {
                  const active = watch('initialStatus') === value;
                  return (
                    <Pressable
                      key={value}
                      onPress={() => setValue('initialStatus', value, { shouldDirty: true })}
                      className={`flex-1 rounded-xl border px-2 py-2.5 items-center ${active ? 'bg-primary border-primary' : 'bg-card border-border'}`}
                    >
                      <UText className={`text-2xs font-semibold ${active ? 'text-primary-foreground' : 'text-muted-foreground'}`}>
                        {value.replace('_', ' ')}
                      </UText>
                    </Pressable>
                  );
                })}
              </View>
            </Field>
          )}
        </SectionCard>

        {/* Customer */}
        <SectionCard
          title="Customer"
          action={
            <Button variant="ghost" size="sm" icon={<UserSearch size={15} color="#1D4ED8" />} onPress={() => setCustomerSearchOpen(true)}>
              Find
            </Button>
          }
        >
          <Field label="Name" required={channel !== 'IN_STORE'} error={fieldError('customerName')}>
            <Input value={watch('customerName')} onChangeText={(value) => setValue('customerName', value)} placeholder={channel === 'IN_STORE' ? 'Optional for counter sales' : 'Customer name'} />
          </Field>
          <Field label="Phone" required={channel !== 'IN_STORE'} error={fieldError('customerPhone')}>
            <Input
              value={watch('customerPhone')}
              onChangeText={(value) => setValue('customerPhone', value)}
              keyboardType="phone-pad"
              placeholder="01XXXXXXXXX"
            />
          </Field>
          <Field label="Alternate phone" error={fieldError('customerAltPhone')}>
            <Input value={watch('customerAltPhone')} onChangeText={(value) => setValue('customerAltPhone', value)} keyboardType="phone-pad" />
          </Field>
          {mode === 'create' && (
            <Checkbox checked={watch('saveCustomer')} onToggle={(value) => setValue('saveCustomer', value)} label="Save/update the customer profile" />
          )}
        </SectionCard>

        {/* Delivery */}
        {channel !== 'IN_STORE' && (
          <SectionCard title="Delivery">
            <Field label="Address" required error={fieldError('deliveryAddress')}>
              <Textarea value={watch('deliveryAddress')} onChangeText={(value) => setValue('deliveryAddress', value)} />
            </Field>
            <Field label="District" required error={fieldError('deliveryDistrict')}>
              <Select
                value={watch('deliveryDistrict') || null}
                onChange={(value) => setValue('deliveryDistrict', value, { shouldDirty: true })}
                options={DISTRICT_OPTIONS}
                placeholder="Choose district"
                searchable
                error={Boolean(errors.deliveryDistrict)}
              />
            </Field>
            <Field label="Upazila / thana (optional)">
              <Input value={watch('deliveryUpazila')} onChangeText={(value) => setValue('deliveryUpazila', value)} />
            </Field>
            <Field label="Delivery note (optional)">
              <Input value={watch('deliveryNote')} onChangeText={(value) => setValue('deliveryNote', value)} placeholder="Landmark, rider instructions…" />
            </Field>
          </SectionCard>
        )}

        {/* Items */}
        <SectionCard
          title={`Items (${fields.length})`}
          action={
            <Button variant="outline" size="sm" icon={<Plus size={15} color="#101828" />} onPress={() => setPickerOpen(true)}>
              Add item
            </Button>
          }
        >
          {fields.length === 0 && (
            <UText variant="caption">No items yet. Tap “Add item” to search the catalogue.</UText>
          )}
          {fields.map((field, index) => {
            const line = lines[index];
            const available = availability.data?.[line.stockItemId];
            const net = lineNet(Number(line.quantity) || 0, line.unitPrice || '0', line.discountType, line.discountValue || null);
            return (
              <View key={field.id} className="rounded-xl border border-border p-3 gap-2">
                <View className="flex-row items-start gap-2">
                  <View className="flex-1 gap-0.5">
                    <UText className="font-medium" numberOfLines={2}>
                      {line.title}
                    </UText>
                    <UText variant="caption">
                      {line.sku}
                      {available != null ? ` · ${available} available` : ''}
                    </UText>
                  </View>
                  <IconButton
                    size="sm"
                    icon={<Trash2 size={16} color="#D92D20" />}
                    onPress={() => remove(index)}
                    accessibilityLabel="Remove line"
                  />
                </View>

                <View className="flex-row gap-2">
                  <View className="w-20">
                    <Field label="Qty" error={(errors.lines?.[index] as { quantity?: { message?: string } })?.quantity?.message}>
                      <Input
                        value={String(line.quantity)}
                        onChangeText={(value) => setValue(`lines.${index}.quantity`, Number(value.replace(/\D/g, '')) || 0, { shouldDirty: true })}
                        keyboardType="number-pad"
                      />
                    </Field>
                  </View>
                  <View className="flex-1">
                    <Field label="Unit price" error={(errors.lines?.[index] as { unitPrice?: { message?: string } })?.unitPrice?.message}>
                      <Input value={line.unitPrice} onChangeText={(value) => setValue(`lines.${index}.unitPrice`, value, { shouldDirty: true })} keyboardType="decimal-pad" />
                    </Field>
                  </View>
                </View>

                <View className="flex-row gap-2 items-end">
                  <View className="w-32">
                    <Field label="Discount type">
                      <Select
                        value={line.discountType}
                        onChange={(value) => setValue(`lines.${index}.discountType`, value as 'FIXED' | 'PERCENT' | null, { shouldDirty: true })}
                        options={[
                          { value: 'FIXED', label: 'Fixed ৳' },
                          { value: 'PERCENT', label: 'Percent %' },
                        ]}
                        placeholder="None"
                      />
                    </Field>
                  </View>
                  {line.discountType && (
                    <View className="flex-1">
                      <Field label="Value">
                        <Input value={line.discountValue} onChangeText={(value) => setValue(`lines.${index}.discountValue`, value, { shouldDirty: true })} keyboardType="decimal-pad" />
                      </Field>
                    </View>
                  )}
                  <UText className="font-bold pb-3">{formatMoney(net)}</UText>
                </View>
              </View>
            );
          })}
          {errors.lines?.message && (
            <UText variant="caption" className="text-destructive">
              {errors.lines.message}
            </UText>
          )}
          {availability.isLoading && <Spinner className="py-1" />}
        </SectionCard>

        {/* Charges */}
        <SectionCard title="Charges & payment">
          <Field label="Delivery charge" error={fieldError('deliveryCharge')}>
            <Input value={watch('deliveryCharge')} onChangeText={(value) => setValue('deliveryCharge', value)} keyboardType="decimal-pad" placeholder="0.00" />
          </Field>
          <View className="flex-row gap-2">
            <View className="w-36">
              <Field label="Order discount">
                <Select
                  value={watch('orderDiscountType')}
                  onChange={(value) => setValue('orderDiscountType', value as 'FIXED' | 'PERCENT' | null)}
                  options={[
                    { value: 'FIXED', label: 'Fixed ৳' },
                    { value: 'PERCENT', label: 'Percent %' },
                  ]}
                  placeholder="None"
                />
              </Field>
            </View>
            {watch('orderDiscountType') && (
              <View className="flex-1">
                <Field label="Value" error={fieldError('orderDiscountValue')}>
                  <Input value={watch('orderDiscountValue')} onChangeText={(value) => setValue('orderDiscountValue', value)} keyboardType="decimal-pad" />
                </Field>
              </View>
            )}
          </View>
          <Field label="Amount paid now" error={fieldError('amountPaid')} hint="Cash collected up front, if any.">
            <Input value={watch('amountPaid')} onChangeText={(value) => setValue('amountPaid', value)} keyboardType="decimal-pad" placeholder="0.00" />
          </Field>
        </SectionCard>

        {/* Notes */}
        <SectionCard title="Notes">
          <Field label="Internal note">
            <Textarea value={watch('internalNote')} onChangeText={(value) => setValue('internalNote', value)} maxLength={1000} />
          </Field>
          <Field label="Courier note" hint="Visible to the courier; hidden for in-store sales.">
            <Textarea value={watch('courierNote')} onChangeText={(value) => setValue('courierNote', value)} maxLength={500} />
          </Field>
          {mode === 'edit' && (
            <Field label="Change reason (optional)" hint="Recorded in the audit trail for edits.">
              <Input value={watch('reason')} onChangeText={(value) => setValue('reason', value)} maxLength={500} />
            </Field>
          )}
        </SectionCard>

        {/* Totals preview */}
        <View className="rounded-2xl border border-primary/30 bg-accent p-4 gap-1.5">
          <UText variant="label">Order total (preview)</UText>
          <UText className="text-2xl font-extrabold text-primary">{formatMoney(totals)}</UText>
          <UText variant="caption">The server recomputes all amounts authoritatively on save.</UText>
        </View>
      </ScrollView>

      {/* Sticky submit */}
      <View className="absolute bottom-0 left-0 right-0 border-t border-border bg-card px-4 py-3">
        <Button
          size="lg"
          loading={isSubmitting || createOrder.isPending || updateOrder.isPending}
          onPress={() => {
            onSubmit().catch(() => undefined);
          }}
        >
          {mode === 'create' ? 'Create order' : 'Save changes'}
        </Button>
      </View>

      <ProductPickerSheet open={pickerOpen} onClose={() => setPickerOpen(false)} onAdd={addLine} mode="order" />

      {/* Customer search */}
      <Sheet
        open={customerSearchOpen}
        onClose={() => {
          setCustomerSearchOpen(false);
          setCustomerResults(null);
        }}
        title="Find customer"
      >
        <View className="gap-3">
          <View className="flex-row gap-2">
            <Input
              value={customerQuery}
              onChangeText={setCustomerQuery}
              placeholder="Phone or name…"
              keyboardType="default"
              leftIcon={<Search size={18} color="#98A2B3" />}
              containerClassName="flex-1"
            />
            <Button loading={searching} onPress={searchCustomers}>
              Search
            </Button>
          </View>
          {customerResults?.length === 0 && <UText variant="caption">No customers matched.</UText>}
          {customerResults?.map((customer) => (
            <Pressable key={customer.id} onPress={() => pickCustomer(customer)} className="rounded-xl border border-border p-3 active:bg-muted">
              <View className="flex-row items-center justify-between gap-2">
                <UText className="font-medium flex-1">{customer.name}</UText>
                {customer.code && <Badge>{customer.code}</Badge>}
              </View>
              <UText variant="caption">{customer.primaryPhone}</UText>
            </Pressable>
          ))}
          <UText variant="caption">Phone matching never merges profiles — the server creates or updates per your save choice.</UText>
        </View>
      </Sheet>
    </KeyboardAvoidingView>
  );
}
