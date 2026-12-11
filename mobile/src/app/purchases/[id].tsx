import { useState } from 'react';
import { ScrollView, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { ApiError } from '@/api/client';
import { formatDate, formatDateTime, formatMoney, moneyAdd, moneyMul } from '@/lib';
import { can } from '@/lib/permissions';
import { useAuth } from '@/store/auth';
import { useCancelPurchase, usePurchaseDetail } from '@/features/purchases/api';
import { PURCHASE_STATUS_LABELS, statusTone } from '@/lib/status';
import { AppHeader, DetailRow, SectionCard } from '@/components/shared/layout';
import { Badge, Dialog, Spinner } from '@/components/ui/overlays';
import { Button, UText } from '@/components/ui/primitives';
import { Field, Textarea } from '@/components/ui/inputs';
import { ErrorState } from '@/components/shared/states';

export default function PurchaseDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const purchaseId = String(id);
  const me = useAuth((s) => s.me);

  const purchase = usePurchaseDetail(purchaseId);
  const cancel = useCancelPurchase(purchaseId);
  const canEdit = can(me, 'purchases.edit');
  const canReceive = can(me, 'purchases.receive');
  const canCancel = can(me, 'purchases.cancel');
  const canCost = can(me, 'costs.view');

  const [cancelOpen, setCancelOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);

  if (purchase.isLoading || !purchase.data) {
    return (
      <View className="flex-1 bg-background">
        <AppHeader title="Purchase" />
        {purchase.isError ? <ErrorState error={purchase.error} onRetry={() => purchase.refetch()} /> : <Spinner />}
      </View>
    );
  }

  const data = purchase.data;
  const isPending = data.status === 'PENDING';
  const isPartial = data.status === 'PARTIALLY_RECEIVED';
  const isReceived = data.status === 'RECEIVED';
  const plannedTotal = data.lines.reduce(
    (sum, line) => moneyAdd(sum, moneyMul(line.plannedUnitCost ?? '0', line.quantity)),
    '0',
  );

  return (
    <View className="flex-1 bg-background">
      <AppHeader
        title={data.code}
        subtitle={`${PURCHASE_STATUS_LABELS[data.status] ?? data.status} · v${data.version}`}
        right={
          <Badge tone={statusTone(data.status)}>
            {PURCHASE_STATUS_LABELS[data.status] ?? data.status}
          </Badge>
        }
      />

      <ScrollView contentContainerStyle={{ padding: 16, gap: 12, paddingBottom: 120 }}>
        <SectionCard title="Supplier">
          <DetailRow label="Name" value={data.supplierName || '—'} />
          <DetailRow label="Contact" value={data.supplierContactPerson} />
          <DetailRow label="Phone" value={data.supplierPhone} />
          <DetailRow label="Invoice no." value={data.supplierInvoiceNo} />
          <DetailRow label="Purchase date" value={formatDate(data.purchaseDate)} />
          <DetailRow label="Store" value={data.store?.name} />
          <DetailRow label="Created" value={formatDateTime(data.createdAt)} />
        </SectionCard>

        <SectionCard title={`Lines (${data.lines.length})`}>
          {canCost && (
            <View className="flex-row justify-between pb-1">
              <UText variant="caption">Planned total (lines)</UText>
              <UText className="text-xs font-semibold">{formatMoney(plannedTotal)}</UText>
            </View>
          )}
          {data.lines.map((line) => {
            const remaining = Math.max(0, line.quantity - (line.receivedQuantity ?? 0));
            return (
              <View key={line.id} className="rounded-xl border border-border p-3 gap-1.5">
                <View className="flex-row items-center justify-between gap-2">
                  <UText className="text-sm font-medium flex-1" numberOfLines={1}>
                    {line.stockItem?.product?.title ?? 'Item'}
                    {line.stockItem?.variantLabel ? ` · ${line.stockItem.variantLabel}` : ''}
                  </UText>
                  {canCost && <UText className="text-xs font-bold">{formatMoney(line.plannedUnitCost)}</UText>}
                </View>
                <View className="flex-row items-center gap-3">
                  <UText variant="caption">
                    {line.stockItem?.sku ?? ''} · ordered {line.quantity} · received {line.receivedQuantity ?? 0}
                  </UText>
                  {remaining > 0 && <Badge tone="warning">{remaining} left</Badge>}
                </View>
              </View>
            );
          })}
        </SectionCard>

        <SectionCard title="Receipts">
          {(data.receipts ?? []).length === 0 && <UText variant="caption">Nothing received yet.</UText>}
          {(data.receipts ?? []).map((receipt) => (
            <View key={receipt.id} className="rounded-xl border border-border p-3 gap-1">
              <View className="flex-row items-center justify-between gap-2">
                <UText className="text-sm font-medium">{receipt.code}</UText>
                <Badge tone={receipt.overReceived ? 'warning' : 'success'}>
                  {receipt.overReceived ? 'Over-received' : 'Received'}
                </Badge>
              </View>
              <UText variant="caption">
                {formatDateTime(receipt.receivedAt)} by {receipt.receivedBy?.name ?? '—'}
              </UText>
              {receipt.overReceiptReason && <UText variant="caption">Reason: {receipt.overReceiptReason}</UText>}
            </View>
          ))}
        </SectionCard>
      </ScrollView>

      <View className="absolute bottom-0 left-0 right-0 border-t border-border bg-card px-4 py-3 flex-row gap-2">
        {(isPending || isPartial) && canReceive && (
          <Button
            className="flex-1"
            onPress={() => router.push({ pathname: '/purchases/[id]/receive', params: { id: purchaseId } })}
          >
            Receive stock
          </Button>
        )}
        {isPending && canEdit && (
          <Button variant="outline" onPress={() => router.push({ pathname: '/purchases/[id]/edit', params: { id: purchaseId } })}>
            Edit
          </Button>
        )}
        {(isPending || isPartial) && canCancel && (
          <Button
            variant="outline"
            labelClassName="text-destructive"
            onPress={() => {
              setReason('');
              setError(null);
              setCancelOpen(true);
            }}
          >
            Cancel
          </Button>
        )}
        {isReceived && (
          <UText variant="caption" className="text-center flex-1">
            Fully received — no further actions.
          </UText>
        )}
        {data.status === 'CANCELLED' && (
          <UText variant="caption" className="text-center flex-1">
            This purchase was cancelled.
          </UText>
        )}
      </View>

      <Dialog
        open={cancelOpen}
        onClose={() => setCancelOpen(false)}
        title="Cancel purchase?"
        footer={
          <View className="gap-2">
            <Button
              variant="destructive"
              loading={cancel.isPending}
              onPress={() => {
                if (reason.trim().length < 5) {
                  setError('Provide at least 5 characters.');
                  return;
                }
                cancel.mutate(reason.trim(), {
                  onSuccess: () => setCancelOpen(false),
                  onError: (err) => setError(err instanceof ApiError ? err.message : 'Could not cancel.'),
                });
              }}
            >
              Cancel purchase
            </Button>
            <Button variant="outline" onPress={() => setCancelOpen(false)}>
              Keep it
            </Button>
          </View>
        }
      >
        <UText variant="caption">Receiving more than the ordered quantity needs an over-receipt reason.</UText>
        <Field label="Reason" required>
          <Textarea value={reason} onChangeText={setReason} maxLength={500} />
        </Field>
        {error && <UText className="text-destructive text-sm">{error}</UText>}
      </Dialog>
    </View>
  );
}
