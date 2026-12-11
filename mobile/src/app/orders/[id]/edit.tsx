import { View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { OrderForm } from '@/features/orders/order-form';
import { useOrderDetail } from '@/features/orders/api';
import { AppHeader } from '@/components/shared/layout';
import { Spinner } from '@/components/ui/overlays';
import { ErrorState } from '@/components/shared/states';

export default function EditOrderScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const orderId = String(id);
  const order = useOrderDetail(orderId);

  return (
    <View className="flex-1 bg-background">
      <AppHeader title="Edit order" subtitle={order.data?.code} />
      {order.isLoading || !order.data ? (
        order.isError ? (
          <ErrorState error={order.error} onRetry={() => order.refetch()} />
        ) : (
          <Spinner />
        )
      ) : (
        <OrderForm mode="edit" order={order.data} />
      )}
    </View>
  );
}
