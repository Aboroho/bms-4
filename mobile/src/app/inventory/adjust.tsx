import { useState } from 'react';
import { KeyboardAvoidingView, Platform, Pressable, ScrollView, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { z } from 'zod';
import { ApiError } from '@/api/client';
import { can } from '@/lib/permissions';
import { useAuth } from '@/store/auth';
import { useCreateAdjustment } from '@/features/inventory/api';
import { useStockItemSearch } from '@/features/pickers/api';
import { useStoreContext } from '@/features/stores/api';
import { AppHeader, SectionCard } from '@/components/shared/layout';
import { Button, UText } from '@/components/ui/primitives';
import { Checkbox, Field, Input, Select, Textarea } from '@/components/ui/inputs';
import { Badge } from '@/components/ui/overlays';

const schema = z.object({
  storeId: z.string().min(1, 'Choose a store'),
  stockItemId: z.string().min(1, 'Choose an item'),
  bucket: z.enum(['SELLABLE', 'DAMAGED', 'PENDING_INSPECTION']),
  direction: z.union([z.literal(1), z.literal(-1)]),
  quantity: z.number().int().positive('Enter a quantity greater than zero'),
  reasonKind: z.enum(['STOCK_COUNT', 'LOST', 'FOUND', 'SAMPLE_GIFT', 'WRITE_OFF', 'OTHER']),
  reason: z.string().trim().min(5, 'Describe the reason (at least 5 characters)').max(500),
  note: z.string().max(500),
  allowNegative: z.boolean(),
  overrideReason: z.string().max(500),
});

const REASON_KINDS = [
  { value: 'STOCK_COUNT', label: 'Stock count' },
  { value: 'LOST', label: 'Lost' },
  { value: 'FOUND', label: 'Found' },
  { value: 'SAMPLE_GIFT', label: 'Sample / gift' },
  { value: 'WRITE_OFF', label: 'Write off' },
  { value: 'OTHER', label: 'Other' },
];

const BUCKETS = [
  { value: 'SELLABLE', label: 'Sellable' },
  { value: 'DAMAGED', label: 'Damaged' },
  { value: 'PENDING_INSPECTION', label: 'Pending inspection' },
];

/** Stock adjustment form (direction + bucket + reason, per backend rules). */
export default function AdjustScreen() {
  const params = useLocalSearchParams<{ stockItemId?: string; productId?: string; title?: string }>();
  const me = useAuth((s) => s.me);
  const storeContext = useStoreContext();
  const canOverride = can(me, 'inventory.override');
  const createAdjustment = useCreateAdjustment();

  const [storeId, setStoreId] = useState<string | null>(storeContext.activeStoreId);
  const [stockItemId, setStockItemId] = useState(String(params.stockItemId ?? ''));
  const [bucket, setBucket] = useState('SELLABLE');
  const [direction, setDirection] = useState<1 | -1>(1);
  const [quantity, setQuantity] = useState('1');
  const [reasonKind, setReasonKind] = useState('STOCK_COUNT');
  const [reason, setReason] = useState('');
  const [note, setNote] = useState('');
  const [allowNegative, setAllowNegative] = useState(false);
  const [overrideReason, setOverrideReason] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [submitError, setSubmitError] = useState<string | null>(null);

  const [itemQuery, setItemQuery] = useState('');
  const itemSearch = useStockItemSearch(itemQuery, itemQuery.trim().length >= 1);

  const submit = async () => {
    setSubmitError(null);
    const parsed = schema.safeParse({
      storeId: storeId ?? '',
      stockItemId,
      bucket,
      direction,
      quantity: Number(quantity),
      reasonKind,
      reason: reason.trim(),
      note: note.trim(),
      allowNegative,
      overrideReason: overrideReason.trim(),
    });
    if (!parsed.success) {
      const next: Record<string, string> = {};
      for (const issue of parsed.error.issues) next[String(issue.path[0])] = issue.message;
      setErrors(next);
      return;
    }
    setErrors({});
    try {
      await createAdjustment.mutateAsync({
        storeId: parsed.data.storeId,
        stockItemId: parsed.data.stockItemId,
        bucket: parsed.data.bucket,
        direction: parsed.data.direction,
        quantity: parsed.data.quantity,
        reasonKind: parsed.data.reasonKind,
        reason: parsed.data.reason,
        note: parsed.data.note || null,
        allowNegative: parsed.data.allowNegative,
        overrideReason: parsed.data.overrideReason || null,
      });
      router.back();
    } catch (error) {
      if (error instanceof ApiError) {
        const firstField = error.fieldErrors ? Object.values(error.fieldErrors)[0]?.[0] : undefined;
        setSubmitError(firstField ? `${error.message} — ${firstField}` : error.message);
      } else {
        setSubmitError('Could not create the adjustment.');
      }
    }
  };

  return (
    <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} className="flex-1 bg-background">
      <AppHeader title="Stock adjustment" subtitle="Correct on-hand quantities" />
      <ScrollView contentContainerStyle={{ padding: 16, gap: 12, paddingBottom: 140 }} keyboardShouldPersistTaps="handled">
        {submitError && (
          <View className="rounded-xl border border-destructive/40 bg-[#FEF3F2] px-4 py-3">
            <UText className="text-destructive text-sm">{submitError}</UText>
          </View>
        )}

        <SectionCard title="Item & store">
          <Field label="Store" required error={errors.storeId}>
            <Select
              value={storeId}
              onChange={setStoreId}
              options={storeContext.stores.map((store) => ({ value: store.id, label: store.name }))}
              disabled={storeContext.stores.length <= 1}
            />
          </Field>

          {stockItemId ? (
            <View className="rounded-xl border border-border p-3 flex-row items-center gap-2">
              <View className="flex-1">
                <UText className="font-medium" numberOfLines={1}>
                  {params.title ? String(params.title) : 'Selected item'}
                </UText>
                <UText variant="caption">Stock item ID attached</UText>
              </View>
              <Button variant="ghost" size="sm" onPress={() => setStockItemId('')}>
                Change
              </Button>
            </View>
          ) : (
            <Field label="Search item" required error={errors.stockItemId}>
              <Input value={itemQuery} onChangeText={setItemQuery} placeholder="SKU or product title…" />
            </Field>
          )}

          {!stockItemId && itemQuery.trim().length >= 1 && (
            <View className="gap-1.5">
              {itemSearch.isLoading && <UText variant="caption">Searching…</UText>}
              {(itemSearch.data ?? []).slice(0, 8).map((item) => (
                <Button
                  key={item.id}
                  variant="outline"
                  size="sm"
                  className="justify-start"
                  onPress={() => {
                    setStockItemId(item.id);
                    setItemQuery('');
                  }}
                >
                  {item.sku} — {item.title}
                </Button>
              ))}
              {itemSearch.data?.length === 0 && <UText variant="caption">No items matched.</UText>}
            </View>
          )}
        </SectionCard>

        <SectionCard title="Adjustment">
          <Field label="Bucket" required>
            <Select value={bucket} onChange={setBucket} options={BUCKETS} />
          </Field>
          <Field label="Direction" required hint="Increase adds stock; decrease removes it.">
            <View className="flex-row gap-2">
              <PressableDir active={direction === 1} label="Increase (+)" onPress={() => setDirection(1)} />
              <PressableDir active={direction === -1} label="Decrease (−)" onPress={() => setDirection(-1)} />
            </View>
          </Field>
          <Field label="Quantity" required error={errors.quantity}>
            <Input value={quantity} onChangeText={setQuantity} keyboardType="number-pad" />
          </Field>
          <Field label="Reason kind" required>
            <Select value={reasonKind} onChange={setReasonKind} options={REASON_KINDS} />
          </Field>
          <Field label="Reason" required error={errors.reason} hint="At least 5 characters — recorded in the audit trail.">
            <Textarea value={reason} onChangeText={setReason} maxLength={500} />
          </Field>
          <Field label="Note (optional)">
            <Input value={note} onChangeText={setNote} maxLength={500} />
          </Field>
          {canOverride && (
            <>
              <Checkbox checked={allowNegative} onToggle={setAllowNegative} label="Allow negative balance (override)" />
              {allowNegative && (
                <Field label="Override reason" required={allowNegative} error={errors.overrideReason}>
                  <Textarea value={overrideReason} onChangeText={setOverrideReason} maxLength={500} />
                </Field>
              )}
            </>
          )}
          <View className="flex-row gap-2">
            <Badge tone="info">{direction === 1 ? 'Increase' : 'Decrease'}</Badge>
            <Badge>{BUCKETS.find((entry) => entry.value === bucket)?.label}</Badge>
          </View>
        </SectionCard>
      </ScrollView>

      <View className="absolute bottom-0 left-0 right-0 border-t border-border bg-card px-4 py-3">
        <Button
          size="lg"
          loading={createAdjustment.isPending}
          onPress={() => {
            submit().catch(() => undefined);
          }}
        >
          Create adjustment
        </Button>
      </View>
    </KeyboardAvoidingView>
  );
}

function PressableDir({ active, label, onPress }: { active: boolean; label: string; onPress: () => void }) {
  return (
    <Pressable
      onPress={onPress}
      className={`flex-1 rounded-xl border px-3 py-3 items-center ${active ? 'bg-primary border-primary' : 'bg-card border-border'}`}
    >
      <UText className={`text-sm font-semibold ${active ? 'text-primary-foreground' : 'text-muted-foreground'}`}>{label}</UText>
    </Pressable>
  );
}
