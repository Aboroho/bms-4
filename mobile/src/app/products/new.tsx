import { View } from 'react-native';
import { ProductForm } from '@/features/products/product-form';

export default function NewProductScreen() {
  return (
    <View className="flex-1 bg-background">
      <ProductForm mode="create" />
    </View>
  );
}
