import { useMemo } from 'react';
import { View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { PurchaseForm } from '@/features/purchases/purchase-form';
import { usePurchaseDetail } from '@/features/purchases/api';
import { AppHeader } from '@/components/shared/layout';
import { Spinner } from '@/components/ui/overlays';
import { ErrorState } from '@/components/shared/states';

export default function EditPurchaseScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const purchaseId = String(id);
  const detail = usePurchaseDetail(purchaseId);

  const initial = useMemo(() => {
    const data = detail.data;
    if (!data) return undefined;
    return {
      purchaseDate: data.purchaseDate.slice(0, 10),
      supplierId: data.supplierId ?? null,
      supplierName: data.supplierName ?? '',
      note: data.note ?? '',
      declaredTotal: data.declaredTotal ?? '',
      extraCharge: data.extraCharge ?? '',
      expectedVersion: data.version,
    };
  }, [detail.data]);

  return (
    <View className="flex-1 bg-background">
      {detail.isLoading || !initial ? (
        <>
          <AppHeader title="Edit purchase" />
          {detail.isError ? <ErrorState error={detail.error} onRetry={() => detail.refetch()} /> : <Spinner />}
        </>
      ) : (
        <>
          <AppHeader title="Edit purchase" subtitle={detail.data?.code} />
          <PurchaseForm mode="edit" purchaseId={purchaseId} initial={initial} />
        </>
      )}
    </View>
  );
}
