import { useMemo, useState } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, View } from 'react-native';
import { router } from 'expo-router';
import { Plus, Trash2 } from 'lucide-react-native';
import { ApiError } from '@/api/client';
import { useCreateTransfer, useTransferAvailability, useUpdateTransfer, type TransferFilters } from '@/features/transfers/api';
import { useTransferOptions } from '@/features/transfers/api';
import { useStoreContext } from '@/features/stores/api';
import { ProductPickerSheet, type PickedItem } from '@/components/shared/product-picker';
import { AppHeader, SectionCard } from '@/components/shared/layout';
import { Button, IconButton, UText } from '@/components/ui/primitives';
import { Field, Input, Select, Textarea } from '@/components/ui/inputs';
import { Badge, Spinner } from '@/components/ui/overlays';

type Line = { key: string; stockItemId: string; sku: string; title: string; quantity: number };

/**
 * Transfer create/edit form. Draft transfers hold no stock; both stores must
 * be accessible and different, and the backend enforces unique lines.
 */
export function TransferForm({ mode, transferId, initial }: {
  mode: 'create' | 'edit';
  transferId?: string;
  initial?: { fromStoreId: string; toStoreId: string; note: string; lines: Line[]; expectedVersion: number };
}) {
  const storeContext = useStoreContext();
  const options = useTransferOptions(storeContext.activeStoreId);
  const createTransfer = useCreateTransfer();
  const updateTransfer = useUpdateTransfer(transferId ?? '');

  const [fromStoreId, setFromStoreId] = useState<string | null>(initial?.fromStoreId ?? storeContext.activeStoreId);
  const [toStoreId, setToStoreId] = useState<string | null>(initial?.toStoreId ?? null);
  const [note, setNote] = useState(initial?.note ?? '');
  const [lines, setLines] = useState<Line[]>(initial?.lines ?? []);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [submitError, setSubmitError] = useState<string | null>(null);

  const storeOptions = (options.data?.stores ?? storeContext.stores).map((store) => ({ value: store.id, label: store.name }));
  const stockItemIds = useMemo(() => lines.map((line) => line.stockItemId), [lines]);
  const availability = useTransferAvailability(fromStoreId, stockItemIds);
  const availableById = useMemo(() => {
    const map: Record<string, number> = {};
    for (const row of availability.data ?? []) map[row.stockItemId] = row.available ?? 0;
    return map;
  }, [availability.data]);

  const addLine = (item: PickedItem) => {
    setLines((current) => {
      const existing = current.find((line) => line.stockItemId === item.stockItemId);
      if (existing) return current.map((line) => (line.stockItemId === item.stockItemId ? { ...line, quantity: line.quantity + 1 } : line));
      return [...current, { key: `${item.stockItemId}-${Date.now()}`, stockItemId: item.stockItemId, sku: item.sku, title: item.title, quantity: 1 }];
    });
  };

  const submit = async () => {
    setSubmitError(null);
    const next: Record<string, string> = {};
    if (!fromStoreId) next.fromStoreId = 'Choose a store';
    if (!toStoreId) next.toStoreId = 'Choose a store';
    if (fromStoreId && fromStoreId === toStoreId) next.toStoreId = 'Choose two different stores';
    if (lines.length === 0) next.lines = 'Add at least one item';
    else if (new Set(lines.map((line) => line.stockItemId)).size !== lines.length) next.lines = 'The same item appears twice — combine the quantities';
    else if (lines.some((line) => !Number.isInteger(line.quantity) || line.quantity <= 0)) next.lines = 'Every quantity must be a whole number above zero';
    setErrors(next);
    if (Object.keys(next).length > 0) return;
    const payload = {
      fromStoreId: fromStoreId!,
      toStoreId: toStoreId!,
      note: note.trim() || null,
      lines: lines.map((line) => ({ stockItemId: line.stockItemId, quantity: line.quantity })),
    };
    try {
      if (mode === 'create') {
        const result = await createTransfer.mutateAsync(payload);
        router.replace({ pathname: '/transfers/[id]', params: { id: result.id } } as never);
      } else {
        await updateTransfer.mutateAsync({ ...payload, expectedVersion: initial?.expectedVersion ?? 0 });
        router.back();
      }
    } catch (error) {
      if (error instanceof ApiError) {
        const firstField = error.fieldErrors ? Object.values(error.fieldErrors)[0]?.[0] : undefined;
        setSubmitError(firstField ? `${error.message} — ${firstField}` : error.message);
      } else {
        setSubmitError('Could not save the transfer.');
      }
    }
  };

  return (
    <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} className="flex-1">
      <ScrollView contentContainerStyle={{ padding: 16, gap: 12, paddingBottom: 140 }} keyboardShouldPersistTaps="handled">
        {submitError && (
          <View className="rounded-xl border border-destructive/40 bg-[#FEF3F2] px-4 py-3">
            <UText className="text-destructive text-sm">{submitError}</UText>
          </View>
        )}

        <SectionCard title="Route">
          <Field label="From (sending store)" required error={errors.fromStoreId}>
            <Select value={fromStoreId} onChange={setFromStoreId} options={storeOptions} searchable />
          </Field>
          <Field label="To (receiving store)" required error={errors.toStoreId}>
            <Select value={toStoreId} onChange={setToStoreId} options={storeOptions} searchable />
          </Field>
          <Field label="Note (optional)">
            <Textarea value={note} onChangeText={setNote} maxLength={500} />
          </Field>
        </SectionCard>

        <SectionCard
          title={`Items (${lines.length})`}
          action={
            <Button variant="outline" size="sm" icon={<Plus size={15} color="#101828" />} onPress={() => setPickerOpen(true)}>
              Add item
            </Button>
          }
        >
          {errors.lines && (
            <UText variant="caption" className="text-destructive">
              {errors.lines}
            </UText>
          )}
          {lines.length === 0 && <UText variant="caption">A draft holds no stock until it is sent.</UText>}
          {lines.map((line, index) => {
            const available = availableById[line.stockItemId];
            return (
              <View key={line.key} className="rounded-xl border border-border p-3 gap-2">
                <View className="flex-row items-start gap-2">
                  <View className="flex-1 gap-0.5">
                    <UText className="font-medium" numberOfLines={2}>
                      {line.title}
                    </UText>
                    <UText variant="caption">
                      {line.sku}
                      {availability.data && available != null ? ` · ${available} available at source` : ''}
                    </UText>
                  </View>
                  <IconButton size="sm" icon={<Trash2 size={16} color="#D92D20" />} onPress={() => setLines((current) => current.filter((_, i) => i !== index))} />
                </View>
                <View className="flex-row items-center gap-3">
                  <View className="w-24">
                    <Field label="Qty">
                      <Input
                        value={String(line.quantity)}
                        onChangeText={(value) =>
                          setLines((current) => current.map((row, i) => (i === index ? { ...row, quantity: Number(value.replace(/\D/g, '')) || 0 } : row)))
                        }
                        keyboardType="number-pad"
                      />
                    </Field>
                  </View>
                  {availability.data && available != null && available < line.quantity && (
                    <Badge tone="warning">Short by {line.quantity - available}</Badge>
                  )}
                </View>
              </View>
            );
          })}
          {availability.isLoading && <Spinner className="py-1" />}
        </SectionCard>
      </ScrollView>

      <View className="absolute bottom-0 left-0 right-0 border-t border-border bg-card px-4 py-3">
        <Button
          size="lg"
          loading={createTransfer.isPending || updateTransfer.isPending}
          onPress={() => {
            submit().catch(() => undefined);
          }}
        >
          {mode === 'create' ? 'Create draft transfer' : 'Save draft'}
        </Button>
      </View>

      <ProductPickerSheet open={pickerOpen} onClose={() => setPickerOpen(false)} onAdd={addLine} mode="stock" />
    </KeyboardAvoidingView>
  );
}
