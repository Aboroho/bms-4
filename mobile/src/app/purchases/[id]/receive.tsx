import { useState } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { ApiError } from '@/api/client';
import { formatMoney, todayBusinessDate } from '@/lib';
import { can } from '@/lib/permissions';
import { useAuth } from '@/store/auth';
import { usePurchaseDetail, useReceivePurchase } from '@/features/purchases/api';
import { AppHeader, SectionCard } from '@/components/shared/layout';
import { Badge, Spinner } from '@/components/ui/overlays';
import { Button, UText } from '@/components/ui/primitives';
import { Field, Input, Textarea } from '@/components/ui/inputs';
import { ErrorState } from '@/components/shared/states';

export default function ReceivePurchaseScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const purchaseId = String(id);
  const me = useAuth((s) => s.me);
  const canCost = can(me, 'costs.view');

  const purchase = usePurchaseDetail(purchaseId);
  const receive = useReceivePurchase(purchaseId);

  const [receivedAt, setReceivedAt] = useState(todayBusinessDate());
  const [quantities, setQuantities] = useState<Record<string, string>>({});
  const [costs, setCosts] = useState<Record<string, string>>({});
  const [note, setNote] = useState('');
  const [overReason, setOverReason] = useState('');
  const [error, setError] = useState<string | null>(null);

  if (purchase.isLoading || !purchase.data) {
    return (
      <View className="flex-1 bg-background">
        <AppHeader title="Receive stock" />
        {purchase.isError ? <ErrorState error={purchase.error} onRetry={() => purchase.refetch()} /> : <Spinner />}
      </View>
    );
  }

  const data = purchase.data;
  const willOverReceive = data.lines.some((line) => {
    const remaining = Math.max(0, line.quantity - (line.receivedQuantity ?? 0));
    const entered = Number(quantities[line.id] ?? remaining);
    return entered > remaining;
  });

  const submit = () => {
    setError(null);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(receivedAt)) {
      setError('Enter a valid receipt date.');
      return;
    }
    const lines = data.lines.map((line) => {
      const remaining = Math.max(0, line.quantity - (line.receivedQuantity ?? 0));
      return {
        purchaseLineId: line.id,
        quantity: Number(quantities[line.id] ?? remaining),
        actualUnitCost: costs[line.id] ?? line.actualUnitCost ?? line.plannedUnitCost ?? '0',
      };
    });
    if (lines.some((line) => !Number.isInteger(line.quantity) || line.quantity < 0)) {
      setError('Quantities must be whole numbers (0 or more).');
      return;
    }
    if (willOverReceive && overReason.trim().length < 5) {
      setError('Over-receiving needs a reason of at least 5 characters.');
      return;
    }
    receive.mutate(
      {
        receivedAt,
        note: note.trim() || null,
        lines,
        overReceiptReason: willOverReceive ? overReason.trim() : null,
      },
      {
        onSuccess: () => router.back(),
        onError: (err) => setError(err instanceof ApiError ? err.message : 'Could not receive the purchase.'),
      },
    );
  };

  return (
    <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} className="flex-1">
      <ScrollView contentContainerStyle={{ padding: 16, gap: 12, paddingBottom: 130 }} keyboardShouldPersistTaps="handled">
        <View className="rounded-2xl border border-border bg-card p-3.5 gap-1">
          <UText className="font-bold">{data.code}</UText>
          <UText variant="caption">{data.supplierName || 'Supplier'} · v{data.version}</UText>
        </View>

        <SectionCard title="Receipt details">
          <Field label="Received at (business date)" required>
            <Input value={receivedAt} onChangeText={setReceivedAt} placeholder="YYYY-MM-DD" keyboardType="numbers-and-punctuation" />
          </Field>
          <Field label="Note (optional)">
            <Textarea value={note} onChangeText={setNote} maxLength={500} />
          </Field>
        </SectionCard>

        <SectionCard title={`Lines (${data.lines.length})`}>
          {data.lines.map((line) => {
            const remaining = Math.max(0, line.quantity - (line.receivedQuantity ?? 0));
            const entered = Number(quantities[line.id] ?? remaining);
            const over = entered > remaining;
            return (
              <View key={line.id} className="rounded-xl border border-border p-3 gap-2">
                <View className="flex-row items-center justify-between gap-2">
                  <UText className="text-sm font-medium flex-1" numberOfLines={1}>
                    {line.stockItem?.product?.title ?? 'Item'} · {line.stockItem?.sku ?? ''}
                  </UText>
                  <Badge tone={over ? 'warning' : 'neutral'}>left {remaining}</Badge>
                </View>
                <View className="flex-row gap-2">
                  <View className="w-24">
                    <Field label="Receiving">
                      <Input
                        value={quantities[line.id] ?? String(remaining)}
                        onChangeText={(value) => setQuantities((current) => ({ ...current, [line.id]: value }))}
                        keyboardType="number-pad"
                      />
                    </Field>
                  </View>
                  <View className="flex-1">
                    <Field label="Actual unit cost">
                      <Input
                        value={costs[line.id] ?? line.actualUnitCost ?? line.plannedUnitCost ?? ''}
                        onChangeText={(value) => setCosts((current) => ({ ...current, [line.id]: value }))}
                        keyboardType="decimal-pad"
                        editable={canCost}
                      />
                    </Field>
                  </View>
                </View>
                <UText variant="caption">
                  {formatMoney(costs[line.id] ?? line.actualUnitCost ?? line.plannedUnitCost ?? '0')} × {entered} ={' '}
                  {formatMoney(String(Number(costs[line.id] ?? line.actualUnitCost ?? line.plannedUnitCost ?? '0') * entered))}
                </UText>
              </View>
            );
          })}
        </SectionCard>

        {willOverReceive && (
          <SectionCard title="Over-receipt">
            <UText variant="caption">You are receiving more than ordered — the backend requires a reason.</UText>
            <Field label="Over-receipt reason" required>
              <Textarea value={overReason} onChangeText={setOverReason} maxLength={500} />
            </Field>
          </SectionCard>
        )}

        {error && (
          <View className="rounded-xl border border-destructive/40 bg-[#FEF3F2] px-4 py-3">
            <UText className="text-destructive text-sm">{error}</UText>
          </View>
        )}
      </ScrollView>

      <View className="absolute bottom-0 left-0 right-0 border-t border-border bg-card px-4 py-3">
        <Button
          size="lg"
          loading={receive.isPending}
          onPress={() => {
            submit();
          }}
        >
          Receive stock
        </Button>
      </View>
    </KeyboardAvoidingView>
  );
}
