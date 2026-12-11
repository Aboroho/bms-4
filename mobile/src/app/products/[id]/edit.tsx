import { View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { ProductForm } from '@/features/products/product-form';
import { useProductDetail } from '@/features/products/api';
import { useStoreContext } from '@/features/stores/api';
import { AppHeader } from '@/components/shared/layout';
import { Spinner } from '@/components/ui/overlays';
import { ErrorState } from '@/components/shared/states';

export default function EditProductScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const productId = String(id);
  const storeContext = useStoreContext();
  const detail = useProductDetail(productId, storeContext.activeStoreId);

  return (
    <View className="flex-1 bg-background">
      {detail.isLoading || !detail.data ? (
        <>
          <AppHeader title="Edit product" />
          {detail.isError ? (
            <ErrorState error={detail.error} onRetry={() => detail.refetch()} />
          ) : (
            <Spinner />
          )}
        </>
      ) : (
        <ProductForm mode="edit" detail={detail.data} />
      )}
    </View>
  );
}
