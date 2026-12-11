import { View } from 'react-native';
import { PurchaseForm } from '@/features/purchases/purchase-form';
import { AppHeader } from '@/components/shared/layout';

export default function NewPurchaseScreen() {
  return (
    <View className="flex-1 bg-background">
      <AppHeader title="New purchase" subtitle="Record a supplier purchase" />
      <PurchaseForm mode="create" />
    </View>
  );
}
