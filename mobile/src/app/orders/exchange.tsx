import { useMemo, useState } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { z } from 'zod';
import { Plus, Trash2 } from 'lucide-react-native';
import { ApiError } from '@/api/client';
import { formatMoney, isValidAmount } from '@/lib';
import { DISTRICT_OPTIONS } from '@/lib/geo';
import { useExchangeDraft } from '@/features/orders/api';
import { useCreateExchangeOrder } from '@/features/returns/api';
import type { ExchangeDraft } from '@/api/types';
import { ProductPickerSheet, type PickedItem } from '@/components/shared/product-picker';
import { AppHeader, SectionCard } from '@/components/shared/layout';
import { Button, IconButton, UText } from '@/components/ui/primitives';
import { Field, Input, Select, Textarea } from '@/components/ui/inputs';
import { Badge } from '@/components/ui/overlays';
import { ErrorState } from '@/components/shared/states';
import { LoadingState } from '@/components/shared/states';

const schema = z.object({
  channel: z.enum(['FACEBOOK', 'IN_STORE', 'OTHER']),
  customerName: z.string().min(2, 'Enter the customer name'),
  customerPhone: z.string().min(1, 'Enter the customer phone'),
  deliveryAddress: z.string().min(3, 'Enter the delivery address'),
  deliveryDistrict: z.string().min(2, 'Choose the district'),
  deliveryUpazila: z.string(),
  deliveryCharge: z.string().refine((value) => isValidAmount(value, { required: true }), 'Enter a valid charge'),
  amountPaid: z.string(),
});

type FormValues = z.infer<typeof schema>;

type ReplacementLine = {
  key: string;
  stockItemId: string;
  sku: string;
  title: string;
  unitPrice: string;
  quantity: number;
};

/**
 * Exchange replacement-order screen.
 *
 * Selections are validated by `orders/exchange-draft` first (eligibility is a
 * backend rule); the replacement lines then flow through
 * `returns/create-exchange-order`, which commits order + links atomically.
 */
export default function ExchangeOrderScreen() {
  const params = useLocalSearchParams<{ orderId: string; selections: string }>();
  const originalOrderId = String(params.orderId);
  const selections = useMemo(() => {
    try {
      const parsed = JSON.parse(String(params.selections)) as Array<{ orderLineId: string; quantity: number }>;
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }, [params.selections]);

  const draft = useExchangeDraft(originalOrderId, selections);
  const createExchange = useCreateExchangeOrder();

  const [form, setForm] = useState<FormValues | null>(null);
  const [lines, setLines] = useState<ReplacementLine[]>([]);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [submitError, setSubmitError] = useState<string | null>(null);

  // Seed the form once the draft arrives.
  if (draft.data && form === null) {
    const data = draft.data as ExchangeDraft;
    setForm({
      channel: data.channel,
      customerName: data.customer.name,
      customerPhone: data.customer.phone,
      deliveryAddress: data.customer.address,
      deliveryDistrict: data.customer.district,
      deliveryUpazila: data.customer.upazila ?? '',
      deliveryCharge: '0',
      amountPaid: '',
    });
  }

  if (draft.isLoading || !draft.data) {
    return (
      <View className="flex-1 bg-background">
        <AppHeader title="Exchange" />
        {draft.isError ? (
          <ErrorState error={draft.error} onRetry={() => draft.refetch()} />
        ) : (
          <LoadingState label="Checking eligibility…" />
        )}
      </View>
    );
  }

  const data = draft.data as ExchangeDraft;

  const patch = (values: Partial<FormValues>) => setForm((current) => (current ? { ...current, ...values } : current));

  const addLine = (item: PickedItem) => {
    setLines((current) => {
      const existing = current.find((line) => line.stockItemId === item.stockItemId);
      if (existing) {
        return current.map((line) => (line.stockItemId === item.stockItemId ? { ...line, quantity: line.quantity + 1 } : line));
      }
      return [
        ...current,
        {
          key: `${item.stockItemId}-${Date.now()}`,
          stockItemId: item.stockItemId,
          sku: item.sku,
          title: item.title,
          unitPrice: item.unitPrice,
          quantity: 1,
        },
      ];
    });
  };

  const submit = async () => {
    if (!form) return;
    setErrors({});
    setSubmitError(null);
    const parsed = schema.safeParse(form);
    if (!parsed.success) {
      const next: Record<string, string> = {};
      for (const issue of parsed.error.issues) next[String(issue.path[0])] = issue.message;
      setErrors(next);
      return;
    }
    if (lines.length === 0) {
      setSubmitError('Add at least one replacement item.');
      return;
    }
    try {
      const result = await createExchange.mutateAsync({
        originalOrderId,
        selections,
        storeId: data.storeId,
        channel: parsed.data.channel,
        customerName: parsed.data.customerName.trim(),
        customerPhone: parsed.data.customerPhone.trim(),
        deliveryAddress: parsed.data.deliveryAddress.trim(),
        deliveryDistrict: parsed.data.deliveryDistrict.trim(),
        deliveryUpazila: parsed.data.deliveryUpazila.trim() || null,
        deliveryCharge: parsed.data.deliveryCharge,
        amountPaid: parsed.data.amountPaid || null,
        lines: lines.map((line) => ({
          stockItemId: line.stockItemId,
          quantity: line.quantity,
          unitPrice: line.unitPrice,
          discountType: null,
          discountValue: null,
        })),
      });
      router.replace({ pathname: '/orders/[id]', params: { id: result.orderId } } as never);
    } catch (error) {
      if (error instanceof ApiError) {
        const firstField = error.fieldErrors ? Object.values(error.fieldErrors)[0]?.[0] : undefined;
        setSubmitError(firstField ? `${error.message} — ${firstField}` : error.message);
      } else {
        setSubmitError('Could not create the exchange order.');
      }
    }
  };

  const replacementTotal = lines.reduce((sum, line) => sum + Number(line.unitPrice) * line.quantity, 0);

  return (
    <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} className="flex-1 bg-background">
      <AppHeader title="Create exchange" subtitle={`Original ${data.originalOrder.code}`} />
      <ScrollView contentContainerStyle={{ padding: 16, gap: 12, paddingBottom: 140 }} keyboardShouldPersistTaps="handled">
        {submitError && (
          <View className="rounded-xl border border-destructive/40 bg-[#FEF3F2] px-4 py-3">
            <UText className="text-destructive text-sm">{submitError}</UText>
          </View>
        )}

        <SectionCard title="Original items being exchanged">
          {data.selections.map((selection) => (
            <View key={selection.orderLineId} className="flex-row items-center justify-between gap-2 py-1">
              <UText className="text-sm flex-1" numberOfLines={1}>
                {selection.productTitle}
                {selection.variantLabel ? ` · ${selection.variantLabel}` : ''}
              </UText>
              <Badge tone="warning">× {selection.quantity}</Badge>
            </View>
          ))}
          <UText variant="caption">Eligibility was re-checked by the server just now.</UText>
        </SectionCard>

        <SectionCard title="Customer & delivery">
          <Field label="Channel">
            <Select
              value={form?.channel ?? null}
              onChange={(value) => patch({ channel: value as FormValues['channel'] })}
              options={[
                { value: 'FACEBOOK', label: 'Facebook' },
                { value: 'IN_STORE', label: 'In store' },
                { value: 'OTHER', label: 'Other' },
              ]}
            />
          </Field>
          <Field label="Customer name" required error={errors.customerName}>
            <Input value={form?.customerName ?? ''} onChangeText={(value) => patch({ customerName: value })} />
          </Field>
          <Field label="Customer phone" required error={errors.customerPhone}>
            <Input value={form?.customerPhone ?? ''} onChangeText={(value) => patch({ customerPhone: value })} keyboardType="phone-pad" />
          </Field>
          <Field label="Delivery address" required error={errors.deliveryAddress}>
            <Textarea value={form?.deliveryAddress ?? ''} onChangeText={(value) => patch({ deliveryAddress: value })} />
          </Field>
          <Field label="District" required error={errors.deliveryDistrict}>
            <Select
              value={form?.deliveryDistrict || null}
              onChange={(value) => patch({ deliveryDistrict: value })}
              options={DISTRICT_OPTIONS}
              searchable
              placeholder="Choose district"
            />
          </Field>
          <Field label="Upazila / thana (optional)">
            <Input value={form?.deliveryUpazila ?? ''} onChangeText={(value) => patch({ deliveryUpazila: value })} />
          </Field>
        </SectionCard>

        <SectionCard
          title={`Replacement items (${lines.length})`}
          action={
            <Button variant="outline" size="sm" icon={<Plus size={15} color="#101828" />} onPress={() => setPickerOpen(true)}>
              Add item
            </Button>
          }
        >
          {lines.length === 0 && <UText variant="caption">Add the items the customer is receiving instead.</UText>}
          {lines.map((line) => (
            <View key={line.key} className="rounded-xl border border-border p-3 gap-2">
              <View className="flex-row items-start gap-2">
                <View className="flex-1 gap-0.5">
                  <UText className="font-medium" numberOfLines={2}>
                    {line.title}
                  </UText>
                  <UText variant="caption">{line.sku}</UText>
                </View>
                <IconButton size="sm" icon={<Trash2 size={16} color="#D92D20" />} onPress={() => setLines((current) => current.filter((item) => item.key !== line.key))} />
              </View>
              <View className="flex-row gap-3 items-end">
                <View className="w-20">
                  <Field label="Qty">
                    <Input
                      value={String(line.quantity)}
                      onChangeText={(value) =>
                        setLines((current) =>
                          current.map((item) => (item.key === line.key ? { ...item, quantity: Number(value.replace(/\D/g, '')) || 0 } : item)),
                        )
                      }
                      keyboardType="number-pad"
                    />
                  </Field>
                </View>
                <View className="flex-1">
                  <Field label="Unit price">
                    <Input
                      value={line.unitPrice}
                      onChangeText={(value) => setLines((current) => current.map((item) => (item.key === line.key ? { ...item, unitPrice: value } : item)))}
                      keyboardType="decimal-pad"
                    />
                  </Field>
                </View>
              </View>
            </View>
          ))}
        </SectionCard>

        <SectionCard title="Settlement">
          <Field label="Delivery charge" required error={errors.deliveryCharge}>
            <Input value={form?.deliveryCharge ?? ''} onChangeText={(value) => patch({ deliveryCharge: value })} keyboardType="decimal-pad" />
          </Field>
          <Field label="Amount paid now (optional)" error={errors.amountPaid}>
            <Input value={form?.amountPaid ?? ''} onChangeText={(value) => patch({ amountPaid: value })} keyboardType="decimal-pad" />
          </Field>
          <UText variant="caption">Replacement total (preview): {formatMoney(replacementTotal)}</UText>
        </SectionCard>
      </ScrollView>

      <View className="absolute bottom-0 left-0 right-0 border-t border-border bg-card px-4 py-3">
        <Button size="lg" loading={createExchange.isPending} onPress={submit}>
          Create exchange order
        </Button>
      </View>

      <ProductPickerSheet open={pickerOpen} onClose={() => setPickerOpen(false)} onAdd={addLine} mode="order" />
    </KeyboardAvoidingView>
  );
}
