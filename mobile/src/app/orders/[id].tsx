import { useMemo, useState } from 'react';
import { Pressable, ScrollView, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { AlertCircle, Banknote, Pencil, RefreshCw } from 'lucide-react-native';
import { ApiError } from '@/api/client';
import { formatDateTime, formatMoney } from '@/lib';
import { statusLabel, statusTone } from '@/lib/status';
import { can } from '@/lib/permissions';
import { useAuth } from '@/store/auth';
import { useOrderDetail, useRecordCollected, useResolveDeliveryAttention, useRefreshOrderVersion } from '@/features/orders/api';
import { StatusSheet, OrderDangerActions } from '@/features/orders/components/status-sheet';
import { CourierPanel } from '@/features/orders/components/courier-panel';
import { LinesPanel } from '@/features/orders/components/lines-panel';
import { ReturnsPanel } from '@/features/orders/components/returns-panel';
import { HistoryPanel } from '@/features/orders/components/history-panel';
import { AppHeader, DetailRow, SectionCard } from '@/components/shared/layout';
import { Badge, Dialog, Sheet, Spinner } from '@/components/ui/overlays';
import { Button, IconButton, UText } from '@/components/ui/primitives';
import { Field, Input, Textarea } from '@/components/ui/inputs';
import { ErrorState } from '@/components/shared/states';
import { cn } from '@/lib/cn';

type TabKey = 'summary' | 'lines' | 'courier' | 'returns' | 'history';

export default function OrderDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const orderId = String(id);
  const me = useAuth((s) => s.me);
  const order = useOrderDetail(orderId);

  const [tab, setTab] = useState<TabKey>('summary');
  const [statusOpen, setStatusOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [collectedOpen, setCollectedOpen] = useState(false);
  const [collectedAmount, setCollectedAmount] = useState('');
  const [collectedNote, setCollectedNote] = useState('');
  const [resolveOpen, setResolveOpen] = useState(false);
  const [resolveReason, setResolveReason] = useState('');
  const [actionError, setActionError] = useState<string | null>(null);

  const refreshVersion = useRefreshOrderVersion(orderId);
  const resolveAttention = useResolveDeliveryAttention(orderId);
  const recordCollected = useRecordCollected(orderId);

  const data = order.data;

  const tabs = useMemo(() => {
    const list: Array<{ key: TabKey; label: string }> = [
      { key: 'summary', label: 'Summary' },
      { key: 'lines', label: 'Lines' },
      { key: 'courier', label: 'Courier' },
      { key: 'returns', label: 'Returns' },
      { key: 'history', label: 'History' },
    ];
    return list;
  }, []);

  if (order.isLoading || !data) {
    return (
      <View className="flex-1 bg-background">
        <AppHeader title="Order" />
        {order.isError ? (
          <ErrorState error={order.error} onRetry={() => order.refetch()} />
        ) : (
          <Spinner />
        )}
      </View>
    );
  }

  const canEdit = can(me, 'orders.edit');
  const canSeeCosts = can(me, 'costs.view');
  const canResolve =
    can(me, 'orders.view') &&
    (can(me, 'orders.dispatch') || can(me, 'returns.manage') || can(me, 'returns.inspect'));

  return (
    <View className="flex-1 bg-background">
      <AppHeader
        title={data.code}
        subtitle={`${statusLabel(data.internalStatus)} · ${formatDateTime(data.createdAt)}`}
        right={
          <IconButton
            icon={<RefreshCw size={18} color="#667085" />}
            onPress={() => {
              setActionError(null);
              refreshVersion.mutate(undefined, {
                onSuccess: () => order.refetch(),
                onError: (err) => setActionError(err instanceof ApiError ? err.message : 'Refresh failed.'),
              });
            }}
            accessibilityLabel="Refresh order version"
          />
        }
      />

      <ScrollView contentContainerStyle={{ padding: 16, gap: 12, paddingBottom: 120 }} keyboardShouldPersistTaps="handled">
        {data.attentionNeeded && (
          <Pressable onPress={() => canResolve && setResolveOpen(true)}>
            <View className="rounded-2xl border border-destructive/40 bg-[#FEF3F2] p-3.5 gap-1.5">
              <View className="flex-row items-center gap-2">
                <AlertCircle size={16} color="#D92D20" />
                <UText className="font-semibold text-destructive">Delivery attention needed</UText>
              </View>
              <UText variant="caption">
                {canResolve ? 'Tap to resolve after reviewing the courier discrepancy.' : 'Waiting for an authorised user to resolve.'}
              </UText>
            </View>
          </Pressable>
        )}

        {actionError && (
          <View className="rounded-xl border border-destructive/40 bg-[#FEF3F2] px-3 py-2.5">
            <UText className="text-destructive text-sm">{actionError}</UText>
          </View>
        )}

        <View className="rounded-2xl border border-border bg-card p-4 gap-3">
          <View className="flex-row flex-wrap gap-1.5">
            <Badge tone={statusTone(data.internalStatus)}>{statusLabel(data.internalStatus)}</Badge>
            <Badge tone={statusTone(data.courierStatus)}>{statusLabel(data.courierStatus)}</Badge>
            <Badge tone={statusTone(data.settlementStatus)}>{statusLabel(data.settlementStatus)}</Badge>
            {data.channel && <Badge>{data.channel.replace('_', ' ')}</Badge>}
            {data.isExchange && <Badge tone="info">Exchange order</Badge>}
            {data.store?.name && <Badge>{data.store.name}</Badge>}
          </View>
          <View className="flex-row items-end justify-between gap-3">
            <View className="gap-0.5">
              <UText variant="caption">Customer collectable</UText>
              <UText className="text-2xl font-extrabold">{formatMoney(data.customerCollectable)}</UText>
            </View>
            <View className="gap-0.5 items-end">
              <UText variant="caption">Collected / refunded</UText>
              <UText className="text-sm font-semibold">
                {formatMoney(data.collectedAmount ?? '0')} / {formatMoney(data.refundedAmount ?? '0')}
              </UText>
            </View>
          </View>
        </View>

        {/* Tabs */}
        <View className="flex-row border-b border-border">
          {tabs.map((item) => (
            <Pressable
              key={item.key}
              onPress={() => setTab(item.key)}
              className={cn(
                'flex-1 items-center py-2.5 border-b-2',
                tab === item.key ? 'border-primary' : 'border-transparent',
              )}
            >
              <UText className={cn('text-xs font-semibold', tab === item.key ? 'text-primary' : 'text-muted-foreground')}>
                {item.label}
              </UText>
            </Pressable>
          ))}
        </View>

        {tab === 'summary' && (
          <View className="gap-3">
            <SectionCard title="Customer">
              <DetailRow label="Name" value={data.customerName || 'Walk-in'} />
              <DetailRow label="Phone" value={data.customerPhone ?? undefined} mono />
              <DetailRow label="Alt phone" value={data.customerAltPhone ?? undefined} mono />
              <DetailRow label="District" value={data.deliveryDistrict ?? undefined} />
              <DetailRow label="Address" value={data.deliveryAddress ?? undefined} />
              <DetailRow label="Delivery note" value={data.deliveryNote ?? undefined} />
            </SectionCard>

            <SectionCard title="Totals">
              <DetailRow label="Gross amount" value={data.grossAmount ? formatMoney(data.grossAmount) : undefined} />
              <DetailRow
                label="Line discounts"
                value={data.lineDiscountTotal && data.lineDiscountTotal !== '0' ? `−${formatMoney(data.lineDiscountTotal)}` : undefined}
              />
              <DetailRow
                label="Order discount"
                value={
                  data.orderDiscountAmount && data.orderDiscountAmount !== '0'
                    ? `−${formatMoney(data.orderDiscountAmount)}${data.orderDiscountType === 'PERCENT' ? ` (${data.orderDiscountValue}%)` : ''}`
                    : undefined
                }
              />
              <DetailRow label="Delivery charge" value={data.deliveryCharge ? formatMoney(data.deliveryCharge) : undefined} />
              <DetailRow label="Amount paid" value={data.amountPaid ? formatMoney(data.amountPaid) : undefined} />
              <DetailRow label="Refunded" value={data.refundedAmount && data.refundedAmount !== '0' ? formatMoney(data.refundedAmount) : undefined} />
              {!canSeeCosts && <UText variant="caption">Cost figures are hidden without the costs.view permission.</UText>}
            </SectionCard>

            <SectionCard title="Order info">
              <DetailRow label="Channel" value={data.channel} />
              <DetailRow label="Order date" value={data.orderDate ? formatDateSafe(data.orderDate) : undefined} />
              <DetailRow label="Confirmed" value={data.confirmedAt ? formatDateTime(data.confirmedAt) : undefined} />
              <DetailRow label="Dispatched" value={data.dispatchedAt ? formatDateTime(data.dispatchedAt) : undefined} />
              <DetailRow label="Delivered" value={data.deliveredAt ? formatDateTime(data.deliveredAt) : undefined} />
              <DetailRow label="Cancelled" value={data.cancelledAt ? formatDateTime(data.cancelledAt) : undefined} />
              <DetailRow label="Cancel reason" value={data.cancelReason ?? undefined} />
              <DetailRow label="Internal note" value={data.internalNote ?? undefined} />
              <DetailRow label="Courier note" value={data.courierNote ?? undefined} />
              <DetailRow label="Version" value={String(data.version)} />
              {data.originalOrder && (
                <Pressable onPress={() => router.push({ pathname: '/orders/[id]', params: { id: data.originalOrder!.id } })}>
                  <UText className="text-primary text-sm font-semibold">
                    Original order: {data.originalOrder.code}
                  </UText>
                </Pressable>
              )}
            </SectionCard>

            {data.paymentAssociations.length > 0 && (
              <SectionCard title="Payment matches">
                {data.paymentAssociations.map((association) => (
                  <View key={association.id} className="flex-row items-center justify-between gap-2 py-1">
                    <UText variant="caption" numberOfLines={1} className="flex-1">
                      {association.courierPayment.paymentId} · {formatDateTime(association.createdAt)}
                    </UText>
                    <UText className="text-xs font-semibold">{formatMoney(association.amount)}</UText>
                  </View>
                ))}
              </SectionCard>
            )}
          </View>
        )}

        {tab === 'lines' && <LinesPanel order={data} />}
        {tab === 'courier' && <CourierPanel order={data} />}
        {tab === 'returns' && <ReturnsPanel order={data} />}
        {tab === 'history' && <HistoryPanel order={data} />}
      </ScrollView>

      {/* Bottom action bar */}
      <View className="absolute bottom-0 left-0 right-0 border-t border-border bg-card px-4 py-3 flex-row gap-2">
        <Button
          className="flex-1"
          onPress={() => {
            setActionError(null);
            setStatusOpen(true);
          }}
        >
          Status…
        </Button>
        {canEdit && (
          <Button
            variant="outline"
            icon={<Pencil size={16} color="#101828" />}
            onPress={() => router.push({ pathname: '/orders/[id]/edit', params: { id: orderId } })}
          >
            Edit
          </Button>
        )}
        <Button variant="outline" onPress={() => setMoreOpen(true)}>
          More
        </Button>
      </View>

      <StatusSheet order={data} open={statusOpen} onClose={() => setStatusOpen(false)} />

      {/* More sheet */}
      <Sheet open={moreOpen} onClose={() => setMoreOpen(false)} title="Order actions">
        <View className="gap-2">
          {can(me, 'payments.match') && canEdit && (
            <Button
              variant="outline"
              className="justify-start"
              icon={<Banknote size={16} color="#101828" />}
              onPress={() => {
                setCollectedAmount(data.collectedAmount ?? '0');
                setCollectedOpen(true);
                setMoreOpen(false);
              }}
            >
              Record collected amount
            </Button>
          )}
          <OrderDangerActions order={data} onDone={() => setMoreOpen(false)} />
        </View>
      </Sheet>

      {/* Record collected */}
      <Dialog
        open={collectedOpen}
        onClose={() => setCollectedOpen(false)}
        title="Record collected amount"
        footer={
          <View className="gap-2">
            <Button
              loading={recordCollected.isPending}
              onPress={() => {
                setActionError(null);
                recordCollected.mutate(
                  { collectedAmount: collectedAmount.trim(), note: collectedNote.trim() || null },
                  {
                    onSuccess: () => setCollectedOpen(false),
                    onError: (err) => setActionError(err instanceof ApiError ? err.message : 'Could not record the amount.'),
                  },
                );
              }}
            >
              Record
            </Button>
            <Button variant="outline" onPress={() => setCollectedOpen(false)}>
              Cancel
            </Button>
          </View>
        }
      >
        <Field label="Collected amount (BDT)" required>
          <Input value={collectedAmount} onChangeText={setCollectedAmount} keyboardType="decimal-pad" />
        </Field>
        <Field label="Note (optional)">
          <Textarea value={collectedNote} onChangeText={setCollectedNote} maxLength={500} />
        </Field>
      </Dialog>

      {/* Resolve attention */}
      <Dialog
        open={resolveOpen}
        onClose={() => setResolveOpen(false)}
        title="Resolve delivery attention"
        footer={
          <View className="gap-2">
            <Button
              loading={resolveAttention.isPending}
              onPress={() => {
                if (resolveReason.trim().length < 5) {
                  setActionError('Provide at least 5 characters.');
                  return;
                }
                resolveAttention.mutate(resolveReason.trim(), {
                  onSuccess: () => setResolveOpen(false),
                  onError: (err) => setActionError(err instanceof ApiError ? err.message : 'Could not resolve.'),
                });
              }}
            >
              Mark resolved
            </Button>
            <Button variant="outline" onPress={() => setResolveOpen(false)}>
              Cancel
            </Button>
          </View>
        }
      >
        <UText variant="caption">Record how the courier discrepancy was reviewed.</UText>
        <Field label="Reason" required>
          <Textarea value={resolveReason} onChangeText={setResolveReason} maxLength={500} />
        </Field>
      </Dialog>
    </View>
  );
}

function formatDateSafe(value: string): string {
  // orderDate may be a date-only ISO string; formatDateTime handles both.
  return formatDateTime(value);
}
