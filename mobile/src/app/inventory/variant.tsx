import { useState } from 'react';
import { ScrollView, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { can } from '@/lib/permissions';
import { useAuth } from '@/store/auth';
import { formatDateTime } from '@/lib';
import { statusLabel } from '@/lib/status';
import { useMovements } from '@/features/inventory/api';
import { AppHeader, SectionCard } from '@/components/shared/layout';
import { Badge } from '@/components/ui/overlays';
import { Button, UText } from '@/components/ui/primitives';
import { EmptyState, ErrorState, LoadingState } from '@/components/shared/states';

/** Stock-item detail: recent ledger movements for one SKU at one store. */
export default function VariantStockScreen() {
  const params = useLocalSearchParams<{ stockItemId: string; storeId: string; title?: string }>();
  const stockItemId = String(params.stockItemId);
  const storeId = String(params.storeId);
  const me = useAuth((s) => s.me);
  const canAdjust = can(me, 'inventory.adjust');

  const [take, setTake] = useState(30);
  const movements = useMovements(stockItemId, storeId, take);

  return (
    <View className="flex-1 bg-background">
      <AppHeader title={params.title ? String(params.title) : 'Stock item'} subtitle="Movements & ledger" />
      <ScrollView contentContainerStyle={{ padding: 16, gap: 12, paddingBottom: 100 }}>
        {movements.isLoading ? (
          <LoadingState label="Loading movements…" />
        ) : movements.isError ? (
          <ErrorState error={movements.error} onRetry={() => movements.refetch()} />
        ) : (
          <SectionCard title={`Recent movements (${movements.data?.length ?? 0})`}>
            {(movements.data ?? []).length === 0 && <EmptyState title="No movements" message="Adjustments, sales and transfers will appear here." />}
            <View className="gap-3">
              {(movements.data ?? []).map((movement) => (
                <View key={movement.id} className="flex-row items-start gap-3 border-b border-border pb-2.5">
                  <View
                    className={`h-8 w-8 rounded-full items-center justify-center ${movement.quantity >= 0 ? 'bg-[#ECFDF3]' : 'bg-[#FEF3F2]'}`}
                  >
                    <UText className={`text-xs font-bold ${movement.quantity >= 0 ? 'text-success' : 'text-destructive'}`}>
                      {movement.quantity >= 0 ? '+' : ''}
                      {movement.quantity}
                    </UText>
                  </View>
                  <View className="flex-1 gap-0.5">
                    <UText className="text-sm font-medium" numberOfLines={2}>
                      {movement.movementType.replace(/_/g, ' ')}
                    </UText>
                    <UText variant="caption" numberOfLines={2}>
                      {movement.reason ?? 'No reason'}
                      {movement.store ? ` · ${movement.store.name}` : ''}
                      {movement.balanceAfter != null ? ` · balance ${movement.balanceAfter}` : ''}
                    </UText>
                    <UText variant="caption">
                      {formatDateTime(movement.createdAt)}
                      {movement.actorName ? ` · ${movement.actorName}` : ''}
                    </UText>
                  </View>
                  <Badge tone={movement.quantity >= 0 ? 'success' : 'danger'}>
                    {movement.quantity >= 0 ? 'IN' : 'OUT'}
                  </Badge>
                </View>
              ))}
            </View>
            {(movements.data?.length ?? 0) >= take && (
              <Button variant="outline" size="sm" className="mt-2" onPress={() => setTake((value) => Math.min(100, value + 30))}>
                Load more
              </Button>
            )}
          </SectionCard>
        )}
      </ScrollView>

      {canAdjust && stockItemId && (
        <View className="absolute bottom-0 left-0 right-0 border-t border-border bg-card px-4 py-3">
          <Button
            onPress={() =>
              router.push({ pathname: '/inventory/adjust', params: { stockItemId, title: params.title ?? '' } } as never)
            }
          >
            Adjust this item
          </Button>
        </View>
      )}
    </View>
  );
}
