import { View } from 'react-native';
import { OrderForm } from '@/features/orders/order-form';
import { AppHeader } from '@/components/shared/layout';

export default function NewOrderScreen() {
  return (
    <View className="flex-1 bg-background">
      <AppHeader title="New order" subtitle="Create a sales order" />
      <OrderForm mode="create" />
    </View>
  );
}
