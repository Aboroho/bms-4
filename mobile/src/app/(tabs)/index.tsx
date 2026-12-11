import { useCallback, useMemo } from 'react';
import { Pressable, RefreshControl, ScrollView, View } from 'react-native';
import { router } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Bell, ChevronRight, MapPin, PackageSearch, TriangleAlert } from 'lucide-react-native';
import { formatDateTime, formatMoney } from '@/lib';
import { statusLabel, statusTone } from '@/lib/status';
import { can } from '@/lib/permissions';
import { useAuth } from '@/store/auth';
import { useOverview } from '@/features/overview/api';
import { useStoreContext } from '@/features/stores/api';
import { Badge } from '@/components/ui/overlays';
import { Button, Card, UText } from '@/components/ui/primitives';
import { StatCard } from '@/components/shared/layout';
import { ErrorState, LoadingState } from '@/components/shared/states';
import { Select } from '@/components/ui/inputs';
import { cn } from '@/lib/cn';

/** Map a warning href from the API onto a mobile route + params. */
function warningTarget(href: string): { path: string; params?: Record<string, string> } {
  if (href.startsWith('/orders')) {
    const flag = href.split('flag=')[1];
    return flag ? { path: '/orders', params: { flag } } : { path: '/orders' };
  }
  if (href.startsWith('/inventory')) {
    const status = href.split('status=')[1];
    return status ? { path: '/inventory', params: { stockStatus: status.toUpperCase() } } : { path: '/inventory' };
  }
  if (href.startsWith('/products')) return { path: '/products' };
  return { path: '/(tabs)' };
}

export default function OverviewScreen() {
  const me = useAuth((s) => s.me);
  const overview = useOverview();
  const storeContext = useStoreContext();

  const storeOptions = useMemo(() => {
    const options = storeContext.stores.map((store) => ({ value: store.id, label: store.name }));
    if (me?.role.isAdministrator) options.unshift({ value: 'all', label: 'All stores' });
    return options;
  }, [storeContext.stores, me]);

  const openNotifications = useCallback(() => router.push('/notifications'), []);
  const openWarning = useCallback((href: string) => {
    const target = warningTarget(href);
    router.push({ pathname: target.path as never, params: target.params } as never);
  }, []);

  if (overview.isLoading) return <LoadingState label="Loading dashboard…" />;
  if (overview.isError || !overview.data) {
    return (
      <SafeAreaView edges={['top']} className="flex-1 bg-background">
        <View className="border-b border-border bg-card px-4 py-3">
          <UText variant="subtitle">Overview</UText>
        </View>
        <ErrorState error={overview.error} onRetry={() => overview.refetch()} />
      </SafeAreaView>
    );
  }

  const data = overview.data;
  const warnings = (data.warnings ?? []) as Array<{ code: string; label: string; count: number; href: string; severity: string }>;

  return (
    <SafeAreaView edges={['top']} className="flex-1 bg-background">
      <View className="border-b border-border bg-card">
        <View className="flex-row items-center justify-between gap-2 px-4 pt-1 pb-2">
          <View className="flex-1 gap-0.5">
            <UText variant="caption">Welcome back</UText>
            <UText variant="title" numberOfLines={1}>
              {me?.name ?? 'ROMS'}
            </UText>
          </View>
          <Pressable
            onPress={openNotifications}
            className="h-10 w-10 items-center justify-center rounded-xl bg-muted active:opacity-70"
            accessibilityLabel="Notifications"
          >
            <Bell size={19} color="#101828" />
          </Pressable>
        </View>
        <View className="flex-row items-center gap-2 px-4 pb-3">
          <MapPin size={16} color="#667085" />
          <View className="flex-1">
            <Select
              value={storeContext.activeStoreId}
              onChange={(value) => storeContext.setActiveStore(value)}
              options={storeOptions}
              placeholder="Select store"
            />
          </View>
        </View>
      </View>

      <ScrollView
        contentContainerStyle={{ padding: 16, gap: 14, paddingBottom: 32 }}
        refreshControl={
          <RefreshControl refreshing={overview.isRefetching && !overview.isLoading} onRefresh={() => { overview.refetch().catch(() => undefined); }} />
        }
      >
        <View className="flex-row flex-wrap gap-3">
          <StatCard
            label="Active orders"
            value={data.counts.activeOrders}
            tone="info"
            icon={<ChevronRight size={14} color="#98A2B3" />}
            onPress={() => router.push('/orders')}
          />
          <StatCard
            label="Ready to dispatch"
            value={data.counts.readyToDispatch}
            tone="warning"
            onPress={() => router.push({ pathname: '/orders', params: { status: 'READY_TO_DISPATCH' } } as never)}
          />
        </View>
        <View className="flex-row flex-wrap gap-3">
          <StatCard
            label="Awaiting settlement"
            value={data.counts.awaitingSettlement}
            tone="danger"
            onPress={() => router.push({ pathname: '/payments', params: { quick: 'WARNINGS' } } as never)}
          />
          <StatCard
            label="Active products"
            value={data.counts.activeProducts}
            onPress={() => router.push('/products')}
          />
        </View>

        {data.courierUnconfigured && can(me, 'settings.manage') && (
          <Pressable onPress={() => router.push('/settings/courier')}>
            <Card className="border-warning/40 bg-[#FFFAEB] gap-2">
              <View className="flex-row items-center gap-2">
                <TriangleAlert size={16} color="#B54708" />
                <UText className="font-semibold text-warning">Courier not configured</UText>
              </View>
              <UText variant="caption">Add a courier account so orders can be booked for delivery.</UText>
              <Button variant="outline" size="sm" className="self-start">
                Set up courier
              </Button>
            </Card>
          </Pressable>
        )}

        {warnings.length > 0 && (
          <View className="gap-2">
            <UText variant="label">Needs attention</UText>
            {warnings.map((warning) => (
              <Pressable key={warning.code} onPress={() => openWarning(warning.href)}>
                <Card className="flex-row items-center gap-3 py-3">
                  <View
                    className={cn(
                      'h-9 w-9 rounded-full items-center justify-center',
                      warning.severity === 'CRITICAL' ? 'bg-[#FEF3F2]' : 'bg-[#FFFAEB]',
                    )}
                  >
                    <TriangleAlert size={17} color={warning.severity === 'CRITICAL' ? '#D92D20' : '#B54708'} />
                  </View>
                  <View className="flex-1 gap-0.5">
                    <UText className="font-semibold" numberOfLines={1}>
                      {warning.label}
                    </UText>
                    <UText variant="caption">{warning.count} affected</UText>
                  </View>
                  <Badge tone={warning.severity === 'CRITICAL' ? 'danger' : 'warning'}>Open</Badge>
                </Card>
              </Pressable>
            ))}
          </View>
        )}

        <View className="gap-2">
          <View className="flex-row items-center justify-between">
            <UText variant="label">Recent orders</UText>
            <Pressable onPress={() => router.push('/orders')} hitSlop={8}>
              <UText className="text-primary text-xs font-semibold">View all</UText>
            </Pressable>
          </View>
          {data.recentOrders.length === 0 && (
            <Card>
              <UText variant="caption">No orders yet for {data.store.name}.</UText>
            </Card>
          )}
          {data.recentOrders.map((order) => (
            <Pressable key={order.id} onPress={() => router.push({ pathname: '/orders/[id]', params: { id: order.id } })}>
              <Card className="py-3 gap-1.5">
                <View className="flex-row items-center justify-between gap-2">
                  <UText className="font-bold" numberOfLines={1}>
                    {order.code}
                  </UText>
                  <Badge tone={statusTone(order.internalStatus)}>{statusLabel(order.internalStatus)}</Badge>
                </View>
                <View className="flex-row items-center justify-between gap-2">
                  <UText variant="caption" numberOfLines={1} className="flex-1">
                    {order.customerName || 'Walk-in'} · {formatDateTime(order.createdAt)}
                  </UText>
                  <UText className="text-xs font-semibold">{formatMoney(order.customerCollectable)}</UText>
                </View>
                <View className="flex-row gap-1.5">
                  <Badge tone={statusTone(order.courierStatus)}>{statusLabel(order.courierStatus)}</Badge>
                  <Badge tone={statusTone(order.settlementStatus)}>{statusLabel(order.settlementStatus)}</Badge>
                  {order.store?.name && <Badge>{order.store.name}</Badge>}
                </View>
              </Card>
            </Pressable>
          ))}
        </View>

        <View className="flex-row gap-3">
          <Button variant="outline" size="md" className="flex-1" icon={<PackageSearch size={16} color="#101828" />} onPress={() => router.push('/products')}>
            Catalogue
          </Button>
          <Button variant="outline" size="md" className="flex-1" onPress={() => router.push('/more')}>
            All modules
          </Button>
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}
