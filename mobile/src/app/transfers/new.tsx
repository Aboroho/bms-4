import { View } from 'react-native';
import { TransferForm } from '@/features/transfers/transfer-form';
import { AppHeader } from '@/components/shared/layout';

export default function NewTransferScreen() {
  return (
    <View className="flex-1 bg-background">
      <AppHeader title="New transfer" subtitle="Move stock between stores" />
      <TransferForm mode="create" />
    </View>
  );
}
