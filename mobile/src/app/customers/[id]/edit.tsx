import { useMemo } from 'react';
import { View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { CustomerForm } from '@/features/customers/customer-form';
import { useCustomerDetail } from '@/features/customers/api';
import { AppHeader } from '@/components/shared/layout';
import { Spinner } from '@/components/ui/overlays';
import { ErrorState } from '@/components/shared/states';

export default function EditCustomerScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const customerId = String(id);
  const detail = useCustomerDetail(customerId);

  const initial = useMemo(() => {
    const person = detail.data?.customer;
    if (!person) return undefined;
    return {
      customer: {
        name: person.name,
        primaryPhone: person.primaryPhone,
        altPhone: person.altPhone ?? null,
        email: person.email ?? null,
        notes: person.notes ?? null,
        addresses: (person.addresses ?? []).map((address) => ({
          id: address.id ?? undefined,
          label: address.label ?? null,
          addressLine: address.addressLine,
          district: address.district,
          upazila: address.upazila ?? null,
          isDefault: address.isDefault ?? false,
        })),
      },
    };
  }, [detail.data]);

  return (
    <View className="flex-1 bg-background">
      {detail.isLoading || !initial ? (
        <>
          <AppHeader title="Edit customer" />
          {detail.isError ? <ErrorState error={detail.error} onRetry={() => detail.refetch()} /> : <Spinner />}
        </>
      ) : (
        <>
          <AppHeader title="Edit customer" subtitle={detail.data?.customer.code} />
          <CustomerForm mode="edit" customerId={customerId} initial={initial} />
        </>
      )}
    </View>
  );
}
