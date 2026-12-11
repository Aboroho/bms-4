import { useMemo, useState } from 'react';
import { Pressable, RefreshControl, View } from 'react-native';
import { FlashList } from '@shopify/flash-list';
import { router } from 'expo-router';
import { Plus } from 'lucide-react-native';
import { formatDateTime, formatMoney } from '@/lib';
import { can } from '@/lib/permissions';
import { useAuth } from '@/store/auth';
import { usePaymentSummary, usePayments, type PaymentFilters } from '@/features/payments/api';
import { PAYMENT_STATUS_LABELS, statusTone } from '@/lib/status';
import { ChipSelect, ListPagination, SearchBar, StatusBadge } from '@/components/shared/controls';
import { EmptyState, ErrorState, LoadingState, NoResultsState } from '@/components/shared/states';
import { AppHeader } from '@/components/shared/layout';
import { Sheet } from '@/components/ui/overlays';
import { UText } from '@/components/ui/primitives';

const QUICK_OPTIONS = [
  { value: '', label: 'All' },
  { value: 'UNVERIFIED', label: 'Unverified' },
  { value: 'UNPAID', label: 'Unpaid' },
  { value: 'PAID', label: 'Paid' },
  { value: 'WARNINGS', label: 'Warnings' },
];

export default function PaymentsScreen() {
  const me = useAuth((s) => s.me);
  const canRecord = can(me, 'payments.create');
  const [search, setSearch] = useState('');
  const [quick, setQuick] = useState('');
  const [page, setPage] = useState(1);
  const [quickOpen, setQuickOpen] = useState(false);

  const filters: PaymentFilters = useMemo(
    () => ({ q: search || undefined, quick: quick || undefined, page, pageSize: 20 }),
    [search, quick, page],
  );
  const payments = usePayments(filters);
  const summary = usePaymentSummary();
  const rows = payments.data?.rows ?? [];
  const counts = payments.data?.quickCounts ?? {};

  return (
    <View className="flex-1 bg-background">
      <AppHeader
        title="Payments"
        subtitle="Courier settlements & COD"
        right={
          <Pressable onPress={() => setQuickOpen(true)} hitSlop={8} className="px-3 py-2 rounded-xl bg-muted">
            <UText className="text-xs font-semibold text-primary">Filter</UText>
          </Pressable>
        }
      />

      <View className="bg-card border-b border-border px-4 pb-3 gap-2.5">
        <SearchBar value={search} onChange={(value) => { setPage(1); setSearch(value); }} placeholder="Search payment id, order, consignment…" />
        <View className="flex-row gap-2">
          <View className="flex-1 rounded-xl bg-muted p-2.5 gap-0.5">
            <UText variant="caption">Received (PAID)</UText>
            <UText className="text-sm font-bold">{formatMoney(summary.data?.received ?? '0')}</UText>
          </View>
          <View className="flex-1 rounded-xl bg-muted p-2.5 gap-0.5">
            <UText variant="caption">Matched to orders</UText>
            <UText className="text-sm font-bold">{formatMoney(summary.data?.matched ?? '0')}</UText>
          </View>
        </View>
        <View className="flex-row flex-wrap gap-1.5">
          {QUICK_OPTIONS.slice(1).map((option) => (
            <Pressable
              key={option.value}
              onPress={() => { setPage(1); setQuick(option.value); }}
              className={`rounded-full border px-2.5 py-1 ${quick === option.value ? 'border-primary bg-primary/10' : 'border-border bg-background'}`}
            >
              <UText className={`text-[11px] font-semibold ${quick === option.value ? 'text-primary' : 'text-muted-foreground'}`}>
                {option.label}: {counts[option.value] ?? 0}
              </UText>
            </Pressable>
          ))}
        </View>
      </View>

      {payments.isLoading ? (
        <LoadingState label="Loading payments…" />
      ) : payments.isError ? (
        <ErrorState error={payments.error} onRetry={() => payments.refetch()} />
      ) : rows.length === 0 ? (
        search || quick ? (
          <NoResultsState onClear={() => { setSearch(''); setQuick(''); setPage(1); }} />
        ) : (
          <EmptyState
            title="No courier payments"
            message={canRecord ? 'Record a courier payment batch or sync a provider.' : 'Payments will appear here once recorded.'}
          />
        )
      ) : (
        <FlashList
          data={rows}
          keyExtractor={(item) => item.id}
          contentContainerStyle={{ padding: 16, paddingBottom: 110 }}
          refreshControl={
            <RefreshControl
              refreshing={payments.isRefetching && !payments.isLoading}
              onRefresh={() => { payments.refetch().catch(() => undefined); }}
            />
          }
          renderItem={({ item }) => (
            <Pressable
              onPress={() => router.push({ pathname: '/payments/[id]', params: { id: item.id } })}
              className="mb-2.5 rounded-2xl border border-border bg-card p-3.5 gap-1.5 active:bg-muted"
            >
              <View className="flex-row items-center justify-between gap-2">
                <UText className="font-bold flex-1" numberOfLines={1}>
                  {item.provider} · {item.paymentId}
                </UText>
                <StatusBadge status={item.status} />
              </View>
              <View className="flex-row items-center justify-between gap-2">
                <UText variant="caption">
                  {item.paidAt ? formatDateTime(item.paidAt) : formatDateTime(item.createdAt)}
                </UText>
                <UText className="text-sm font-bold">{formatMoney(item.amount)}</UText>
              </View>
              <View className="flex-row items-center gap-2 flex-wrap">
                <UText variant="caption">
                  Unallocated {formatMoney(item.unallocatedAmount ?? '0')} · {item._count?.associations ?? 0} order(s)
                </UText>
                {!item.isVerified && (
                  <Pressable className="rounded-full bg-[#FEF3C7] px-2 py-0.5">
                    <UText className="text-[10px] font-semibold text-[#B54708]">Unverified</UText>
                  </Pressable>
                )}
                {(item._count?.unmatchedRecords ?? 0) > 0 && (
                  <Pressable className="rounded-full bg-[#FEE4E2] px-2 py-0.5">
                    <UText className="text-[10px] font-semibold text-[#B42318]">Unmatched</UText>
                  </Pressable>
                )}
              </View>
            </Pressable>
          )}
          ListFooterComponent={
            <ListPagination page={payments.data?.page ?? 1} pageSize={payments.data?.pageSize ?? 20} total={payments.data?.total ?? 0} onChange={setPage} />
          }
        />
      )}

      {canRecord && (
        <View className="absolute bottom-5 right-5">
          <Pressable
            onPress={() => router.push('/payments/record')}
            className="h-14 w-14 rounded-full bg-primary items-center justify-center active:opacity-85"
            accessibilityLabel="Record payment"
          >
            <Plus size={26} color="#FFFFFF" />
          </Pressable>
        </View>
      )}

      <Sheet open={quickOpen} onClose={() => setQuickOpen(false)} title="Filter payments">
        <ChipSelect
          options={QUICK_OPTIONS}
          value={quick || null}
          onChange={(value) => { setPage(1); setQuick((value as string) ?? ''); setQuickOpen(false); }}
        />
      </Sheet>
    </View>
  );
}
