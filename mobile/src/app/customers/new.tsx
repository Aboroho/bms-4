import { View } from 'react-native';
import { CustomerForm } from '@/features/customers/customer-form';
import { AppHeader } from '@/components/shared/layout';

export default function NewCustomerScreen() {
  return (
    <View className="flex-1 bg-background">
      <AppHeader title="New customer" />
      <CustomerForm mode="create" />
    </View>
  );
}
