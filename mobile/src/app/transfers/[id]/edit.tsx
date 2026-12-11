import { useMemo } from 'react';
import { View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { TransferForm } from '@/features/transfers/transfer-form';
import { useTransferDetail } from '@/features/transfers/api';
import { AppHeader } from '@/components/shared/layout';
import { Spinner } from '@/components/ui/overlays';
import { ErrorState } from '@/components/shared/states';

export default function EditTransferScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const transferId = String(id);
  const detail = useTransferDetail(transferId);

  const initial = useMemo(() => {
    const data = detail.data;
    if (!data) return undefined;
    return {
      fromStoreId: data.fromStore?.id ?? '',
      toStoreId: data.toStore?.id ?? '',
      note: data.note ?? '',
      expectedVersion: data.version,
      lines: data.lines.map((line) => ({
        key: line.id,
        stockItemId: line.stockItemId,
        sku: line.stockItem?.sku ?? '',
        title: line.stockItem?.product?.title ?? line.stockItem?.sku ?? 'Item',
        quantity: line.quantity,
      })),
    };
  }, [detail.data]);

  return (
    <View className="flex-1 bg-background">
      {detail.isLoading || !initial ? (
        <>
          <AppHeader title="Edit transfer" />
          {detail.isError ? <ErrorState error={detail.error} onRetry={() => detail.refetch()} /> : <Spinner />}
        </>
      ) : (
        <>
          <AppHeader title="Edit transfer" subtitle={detail.data?.code} />
          <TransferForm mode="edit" transferId={transferId} initial={initial} />
        </>
      )}
    </View>
  );
}
