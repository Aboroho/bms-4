import { useState } from 'react';
import { Pressable, ScrollView, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { ApiError } from '@/api/client';
import { formatDate } from '@/lib';
import { can } from '@/lib/permissions';
import { useAuth } from '@/store/auth';
import { useDeleteSupplier, useSupplierDetail, useToggleSupplier } from '@/features/suppliers/api';
import { PURCHASE_STATUS_LABELS, statusTone } from '@/lib/status';
import { AppHeader, DetailRow, SectionCard } from '@/components/shared/layout';
import { Badge, Dialog, Spinner } from '@/components/ui/overlays';
import { Button, UText } from '@/components/ui/primitives';
import { ErrorState } from '@/components/shared/states';

export default function SupplierDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const supplierId = String(id);
  const me = useAuth((s) => s.me);

  const supplier = useSupplierDetail(supplierId);
  const toggle = useToggleSupplier(supplierId);
  const del = useDeleteSupplier(supplierId);
  const canManage = can(me, 'suppliers.manage');

  const [deleteOpen, setDeleteOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (supplier.isLoading || !supplier.data) {
    return (
      <View className="flex-1 bg-background">
        <AppHeader title="Supplier" />
        {supplier.isError ? <ErrorState error={supplier.error} onRetry={() => supplier.refetch()} /> : <Spinner />}
      </View>
    );
  }

  const data = supplier.data;

  return (
    <View className="flex-1 bg-background">
      <AppHeader
        title={data.name}
        subtitle={data.code}
        right={<Badge tone={data.isActive ? 'success' : 'neutral'}>{data.isActive ? 'Active' : 'Archived'}</Badge>}
      />

      <ScrollView contentContainerStyle={{ padding: 16, gap: 12, paddingBottom: 120 }}>
        {error && (
          <View className="rounded-xl border border-destructive/40 bg-[#FEF3F2] px-3 py-2.5">
            <UText className="text-destructive text-sm">{error}</UText>
          </View>
        )}

        <SectionCard title="Contact">
          <DetailRow label="Contact person" value={data.contactPerson} />
          <DetailRow label="Phone" value={data.phone} />
          <DetailRow label="Email" value={data.email} />
          <DetailRow label="Address" value={data.address} />
          <DetailRow label="Purchases" value={data.purchaseCount != null ? String(data.purchaseCount) : undefined} />
          <DetailRow label="Created" value={formatDate((data.createdAt ?? '').slice(0, 10))} />
          <DetailRow label="Note" value={data.note} />
        </SectionCard>

        <SectionCard title="Recent purchases">
          {(data.purchases ?? []).length === 0 && <UText variant="caption">No purchases recorded.</UText>}
          {(data.purchases ?? []).map((purchase) => (
            <Pressable
              key={purchase.id}
              onPress={() => router.push({ pathname: '/purchases/[id]', params: { id: purchase.id } })}
              className="flex-row items-center justify-between gap-2 rounded-xl border border-border p-3 active:bg-muted"
            >
              <View className="flex-1 gap-0.5">
                <UText className="text-sm font-semibold">{purchase.code}</UText>
                <UText variant="caption">{formatDate(purchase.purchaseDate.slice(0, 10))}</UText>
              </View>
              <Badge tone={statusTone(purchase.status)}>
                {PURCHASE_STATUS_LABELS[purchase.status] ?? purchase.status}
              </Badge>
            </Pressable>
          ))}
          <UText variant="caption">Latest 5.</UText>
        </SectionCard>
      </ScrollView>

      <View className="absolute bottom-0 left-0 right-0 border-t border-border bg-card px-4 py-3 flex-row gap-2">
        {canManage && (
          <Button
            className="flex-1"
            variant="outline"
            loading={toggle.isPending}
            onPress={() =>
              toggle.mutate(!data.isActive, {
                onError: (err) => setError(err instanceof ApiError ? err.message : 'Could not update.'),
              })
            }
          >
            {data.isActive ? 'Archive' : 'Reactivate'}
          </Button>
        )}
        {canManage && (
          <Button variant="outline" onPress={() => router.push({ pathname: '/suppliers/[id]/edit', params: { id: supplierId } })}>
            Edit
          </Button>
        )}
        {canManage && !data.isActive && (
          <Button
            variant="destructive"
            onPress={() => {
              setError(null);
              setDeleteOpen(true);
            }}
          >
            Delete
          </Button>
        )}
      </View>

      <Dialog
        open={deleteOpen}
        onClose={() => setDeleteOpen(false)}
        title="Delete supplier?"
        footer={
          <View className="gap-2">
            <Button
              variant="destructive"
              loading={del.isPending}
              onPress={() =>
                del.mutate(undefined, {
                  onSuccess: () => router.back(),
                  onError: (err) => setError(err instanceof ApiError ? err.message : 'Could not delete.'),
                })
              }
            >
              Delete
            </Button>
            <Button variant="outline" onPress={() => setDeleteOpen(false)}>
              Cancel
            </Button>
          </View>
        }
      >
        <UText variant="caption">
          The backend refuses deletion (409) while purchase history exists — archive instead.
        </UText>
      </Dialog>
    </View>
  );
}
