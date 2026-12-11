import { useState } from 'react';
import { Pressable, ScrollView, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { Link2, ShieldCheck, Unlink } from 'lucide-react-native';
import { ApiError } from '@/api/client';
import { formatDateTime, formatMoney } from '@/lib';
import { can } from '@/lib/permissions';
import { useAuth } from '@/store/auth';
import {
  useAllocatePayment,
  useMatchableOrders,
  useMatchOrder,
  usePaymentDetail,
  useUnallocatePayment,
  useVerifyPayment,
} from '@/features/payments/api';
import { PAYMENT_STATUS_LABELS, statusTone } from '@/lib/status';
import { AppHeader, DetailRow, SectionCard } from '@/components/shared/layout';
import { Badge, Dialog, Sheet, Spinner } from '@/components/ui/overlays';
import { Button, UText } from '@/components/ui/primitives';
import { Field, Input, Textarea } from '@/components/ui/inputs';
import { SearchBar } from '@/components/shared/controls';
import { ErrorState } from '@/components/shared/states';

export default function PaymentDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const paymentId = String(id);
  const me = useAuth((s) => s.me);

  const payment = usePaymentDetail(paymentId);
  const allocate = useAllocatePayment(paymentId);
  const unallocate = useUnallocatePayment(paymentId);
  const verify = useVerifyPayment(paymentId);
  const matchOrder = useMatchOrder(paymentId);

  const canAllocate = can(me, 'payments.match');
  const canVerify = can(me, 'payments.create');
  const canMatch = can(me, 'payments.match');

  const [allocateOpen, setAllocateOpen] = useState(false);
  const [matchOpen, setMatchOpen] = useState(false);
  const [unallocating, setUnallocating] = useState<{ associationId: string; amount: string } | null>(null);
  const [orderSearch, setOrderSearch] = useState('');
  const [pickedOrder, setPickedOrder] = useState<{ id: string; code: string; openAmount: string } | null>(null);
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);

  const matchable = useMatchableOrders((allocateOpen || matchOpen) ? orderSearch : '');

  if (payment.isLoading || !payment.data) {
    return (
      <View className="flex-1 bg-background">
        <AppHeader title="Payment" />
        {payment.isError ? <ErrorState error={payment.error} onRetry={() => payment.refetch()} /> : <Spinner />}
      </View>
    );
  }

  const data = payment.data;
  const unallocated = Number(data.unallocatedAmount ?? 0);

  const openAllocate = () => {
    setOrderSearch('');
    setPickedOrder(null);
    setAmount('');
    setError(null);
    setAllocateOpen(true);
  };

  const openMatch = () => {
    setOrderSearch('');
    setPickedOrder(null);
    setAmount('');
    setError(null);
    setMatchOpen(true);
  };

  const submitAllocate = () => {
    setError(null);
    if (!pickedOrder) {
      setError('Choose an order first.');
      return;
    }
    if (!/^\d+(\.\d{1,2})?$/.test(amount.trim())) {
      setError('Enter a valid amount.');
      return;
    }
    allocate.mutate(
      { orderId: pickedOrder.id, amount: amount.trim(), note: null },
      {
        onSuccess: () => setAllocateOpen(false),
        onError: (err) => setError(err instanceof ApiError ? err.message : 'Allocation failed.'),
      },
    );
  };

  const submitMatch = () => {
    setError(null);
    if (!pickedOrder) {
      setError('Choose the order this reference belongs to.');
      return;
    }
    matchOrder.mutate(
      { orderId: pickedOrder.id, unmatchedReference: data.unmatchedRecords?.[0]?.reference ?? null },
      {
        onSuccess: () => setMatchOpen(false),
        onError: (err) => setError(err instanceof ApiError ? err.message : 'Matching failed.'),
      },
    );
  };

  return (
    <View className="flex-1 bg-background">
      <AppHeader
        title={`${data.provider} · ${data.paymentId}`}
        subtitle={formatMoney(data.amount)}
        right={<Badge tone={statusTone(data.status)}>{PAYMENT_STATUS_LABELS[data.status] ?? data.status}</Badge>}
      />

      <ScrollView contentContainerStyle={{ padding: 16, gap: 12, paddingBottom: 120 }}>
        {error && (
          <View className="rounded-xl border border-destructive/40 bg-[#FEF3F2] px-3 py-2.5">
            <UText className="text-destructive text-sm">{error}</UText>
          </View>
        )}

        <SectionCard title="Batch">
          <DetailRow label="Amount" value={formatMoney(data.amount)} />
          <DetailRow label="Unallocated" value={formatMoney(data.unallocatedAmount ?? '0')} />
          <DetailRow label="Deductions" value={formatMoney(data.allocatedDeductions ?? '0')} />
          <DetailRow label="Paid at" value={data.paidAt ? formatDateTime(data.paidAt) : undefined} />
          <DetailRow label="Recorded" value={formatDateTime(data.createdAt)} />
          <DetailRow label="Verified" value={data.isVerified ? 'Yes' : 'No'} />
          {data.verificationError && <DetailRow label="Verification error" value={data.verificationError} />}
          <View className="flex-row gap-2 pt-1">
            {!data.isVerified && canVerify && (
              <Button
                size="sm"
                variant="outline"
                icon={<ShieldCheck size={15} color="#101828" />}
                loading={verify.isPending}
                onPress={() =>
                  verify.mutate(undefined, {
                    onError: (err) => setError(err instanceof ApiError ? err.message : 'Verification failed.'),
                  })
                }
              >
                Verify
              </Button>
            )}
            {unallocated > 0 && canAllocate && (
              <Button size="sm" icon={<Link2 size={15} color="#FFFFFF" />} onPress={openAllocate}>
                Allocate to order
              </Button>
            )}
          </View>
        </SectionCard>

        <SectionCard title={`Matched orders (${(data.associations ?? []).length})`}>
          {(data.associations ?? []).length === 0 && <UText variant="caption">Nothing allocated yet.</UText>}
          {(data.associations ?? []).map((association) => (
            <View key={association.id} className="rounded-xl border border-border p-3 gap-1.5">
              <View className="flex-row items-center justify-between gap-2">
                <Pressable
                  onPress={() => router.push({ pathname: '/orders/[id]', params: { id: association.order.id } })}
                  className="flex-1"
                >
                  <UText className="text-sm font-semibold">{association.order.code}</UText>
                </Pressable>
                <UText className="text-sm font-bold">{formatMoney(association.amount)}</UText>
              </View>
              <UText variant="caption">
                {association.order.customerName} · collectable {formatMoney(association.order.customerCollectable)} ·{' '}
                {association.order.settlementStatus.replace(/_/g, ' ')}
              </UText>
              <View className="flex-row items-center justify-between gap-2">
                <UText variant="caption">
                  {association.actorName ?? '—'} · {formatDateTime(association.createdAt)}
                </UText>
                {canAllocate && (
                  <Pressable
                    onPress={() => {
                      setUnallocating({ associationId: association.id, amount: association.amount });
                      setReason('');
                      setError(null);
                    }}
                    hitSlop={8}
                    className="flex-row items-center gap-1 rounded-lg bg-[#FEE4E2] px-2 py-1"
                  >
                    <Unlink size={12} color="#B42318" />
                    <UText className="text-[11px] font-semibold text-[#B42318]">Unallocate</UText>
                  </Pressable>
                )}
              </View>
            </View>
          ))}
        </SectionCard>

        {(data.unmatchedRecords ?? []).length > 0 && (
          <SectionCard title={`Unmatched records (${data.unmatchedRecords!.length})`}>
            {data.unmatchedRecords!.map((record) => (
              <View key={record.id} className="rounded-xl border border-warning/50 bg-[#FFFAEB] p-3 gap-1.5">
                <UText className="text-sm font-semibold">{record.reference}</UText>
                <UText variant="caption">
                  Collected {formatMoney(record.collectedAmount ?? '0')}
                  {record.deliveryCharge ? ` · delivery ${formatMoney(record.deliveryCharge)}` : ''}
                  {record.codCharge ? ` · cod ${formatMoney(record.codCharge)}` : ''}
                </UText>
                {canMatch && (
                  <Button size="sm" variant="outline" className="self-start" onPress={openMatch}>
                    Match to order
                  </Button>
                )}
              </View>
            ))}
          </SectionCard>
        )}

        {(data.replaced ?? []).length > 0 && (
          <SectionCard title="Replaced allocations">
            {data.replaced!.map((entry) => (
              <View key={entry.id} className="flex-row justify-between gap-2 py-1">
                <UText variant="caption">{entry.order.code}</UText>
                <UText variant="caption">{entry.replacedReason ?? 'replaced'}</UText>
              </View>
            ))}
          </SectionCard>
        )}
      </ScrollView>

      {/* Allocate */}
      <Sheet
        open={allocateOpen}
        onClose={() => setAllocateOpen(false)}
        title="Allocate to an order"
        footer={
          <Button loading={allocate.isPending} onPress={submitAllocate}>
            Allocate
          </Button>
        }
      >
        <View className="gap-3">
          <SearchBar value={orderSearch} onChange={setOrderSearch} placeholder="Search delivered orders…" />
          {matchable.isLoading && <Spinner />}
          {(matchable.data ?? []).slice(0, 8).map((order) => (
            <Pressable
              key={order.id}
              onPress={() => {
                setPickedOrder({ id: order.id, code: order.code, openAmount: order.openAmount });
                setAmount(order.openAmount);
              }}
              className={`rounded-xl border p-3 ${pickedOrder?.id === order.id ? 'border-primary bg-primary/5' : 'border-border'}`}
            >
              <View className="flex-row justify-between gap-2">
                <UText className="text-sm font-semibold">{order.code}</UText>
                <UText className="text-sm font-bold">{formatMoney(order.openAmount)}</UText>
              </View>
              <UText variant="caption">
                {order.customerName} · open {formatMoney(order.openAmount)} of {formatMoney(order.customerCollectable)}
              </UText>
            </Pressable>
          ))}
          <Field label="Amount to allocate" required>
            <Input value={amount} onChangeText={setAmount} keyboardType="decimal-pad" />
          </Field>
          {error && <UText className="text-destructive text-sm">{error}</UText>}
        </View>
      </Sheet>

      {/* Match unmatched record */}
      <Sheet
        open={matchOpen}
        onClose={() => setMatchOpen(false)}
        title="Match reference to order"
        footer={
          <Button loading={matchOrder.isPending} onPress={submitMatch}>
            Match
          </Button>
        }
      >
        <View className="gap-3">
          <UText variant="caption">
            The courier named “{data.unmatchedRecords?.[0]?.reference ?? 'this reference'}” but we could not place it.
          </UText>
          <SearchBar value={orderSearch} onChange={setOrderSearch} placeholder="Search delivered orders…" />
          {matchable.isLoading && <Spinner />}
          {(matchable.data ?? []).slice(0, 8).map((order) => (
            <Pressable
              key={order.id}
              onPress={() => setPickedOrder({ id: order.id, code: order.code, openAmount: order.openAmount })}
              className={`rounded-xl border p-3 ${pickedOrder?.id === order.id ? 'border-primary bg-primary/5' : 'border-border'}`}
            >
              <View className="flex-row justify-between gap-2">
                <UText className="text-sm font-semibold">{order.code}</UText>
                <UText className="text-sm font-bold">{formatMoney(order.openAmount)}</UText>
              </View>
              <UText variant="caption">{order.customerName}</UText>
            </Pressable>
          ))}
          {error && <UText className="text-destructive text-sm">{error}</UText>}
        </View>
      </Sheet>

      {/* Unallocate */}
      <Dialog
        open={unallocating !== null}
        onClose={() => setUnallocating(null)}
        title="Unallocate this amount?"
        footer={
          <View className="gap-2">
            <Button
              variant="destructive"
              loading={unallocate.isPending}
              onPress={() => {
                if (!unallocating) return;
                if (reason.trim().length < 5) {
                  setError('Provide at least 5 characters.');
                  return;
                }
                unallocate.mutate(
                  { associationId: unallocating.associationId, reason: reason.trim() },
                  {
                    onSuccess: () => setUnallocating(null),
                    onError: (err) => setError(err instanceof ApiError ? err.message : 'Could not unallocate.'),
                  },
                );
              }}
            >
              Unallocate {unallocating ? formatMoney(unallocating.amount) : ''}
            </Button>
            <Button variant="outline" onPress={() => setUnallocating(null)}>
              Cancel
            </Button>
          </View>
        }
      >
        <UText variant="caption">The reason is audited and the amount returns to the unallocated pool.</UText>
        <Field label="Reason" required>
          <Textarea value={reason} onChangeText={setReason} maxLength={500} />
        </Field>
        {error && <UText className="text-destructive text-sm">{error}</UText>}
      </Dialog>
    </View>
  );
}
