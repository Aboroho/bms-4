import { useState } from 'react';
import { Pressable, ScrollView, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { Pencil, Phone, Trash2 } from 'lucide-react-native';
import { ApiError } from '@/api/client';
import { formatDateTime } from '@/lib';
import { can } from '@/lib/permissions';
import { useAuth } from '@/store/auth';
import { useArchiveCustomer, useCustomerDetail, useDeleteCustomer, useRestoreCustomer } from '@/features/customers/api';
import { AppHeader, DetailRow, SectionCard } from '@/components/shared/layout';
import { Badge, Dialog, Spinner } from '@/components/ui/overlays';
import { Button, IconButton, UText } from '@/components/ui/primitives';
import { Field, Textarea } from '@/components/ui/inputs';
import { ErrorState } from '@/components/shared/states';
import { statusTone } from '@/lib/status';

export default function CustomerDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const customerId = String(id);
  const me = useAuth((s) => s.me);

  const customer = useCustomerDetail(customerId);
  const archive = useArchiveCustomer(customerId);
  const restore = useRestoreCustomer(customerId);
  const del = useDeleteCustomer(customerId);

  const [dialog, setDialog] = useState<'archive' | 'delete' | null>(null);
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);

  if (customer.isLoading || !customer.data) {
    return (
      <View className="flex-1 bg-background">
        <AppHeader title="Customer" />
        {customer.isError ? <ErrorState error={customer.error} onRetry={() => customer.refetch()} /> : <Spinner />}
      </View>
    );
  }

  const data = customer.data;
  const person = data.customer;
  const isArchived = person.status === 'ARCHIVED';
  const canEdit = can(me, 'customers.edit');
  const canArchive = can(me, 'customers.archive');
  const canDelete = can(me, 'customers.delete');
  const canViewHistory = can(me, 'orders.view');

  const runReasonAction = () => {
    if (reason.trim().length < 5) {
      setError('Provide at least 5 characters.');
      return;
    }
    const mutation = dialog === 'archive' ? archive : del;
    mutation.mutate(reason.trim(), {
      onSuccess: () => {
        setDialog(null);
        customer.refetch().catch(() => undefined);
      },
      onError: (err) => setError(err instanceof ApiError ? err.message : 'Action failed.'),
    });
  };

  return (
    <View className="flex-1 bg-background">
      <AppHeader
        title={person.name}
        subtitle={person.code}
        right={<Badge tone={isArchived ? 'neutral' : 'success'}>{isArchived ? 'Archived' : 'Active'}</Badge>}
      />

      <ScrollView contentContainerStyle={{ padding: 16, gap: 12, paddingBottom: 120 }}>
        {error && (
          <View className="rounded-xl border border-destructive/40 bg-[#FEF3F2] px-3 py-2.5">
            <UText className="text-destructive text-sm">{error}</UText>
          </View>
        )}

        <SectionCard title="Contact">
          <DetailRow label="Primary phone" value={person.primaryPhone} />
          <DetailRow label="Alternate phone" value={person.altPhone} />
          <DetailRow label="Email" value={person.email} />
          <DetailRow label="Orders" value={person.orderCount != null ? String(person.orderCount) : '—'} />
          <DetailRow label="Last order" value={person.lastOrderAt ? formatDateTime(person.lastOrderAt) : undefined} />
          <DetailRow label="Notes" value={person.notes} />
        </SectionCard>

        <SectionCard title={`Addresses (${(person.addresses ?? []).length})`}>
          {(person.addresses ?? []).length === 0 && <UText variant="caption">No addresses saved.</UText>}
          {(person.addresses ?? []).map((address) => (
            <View key={address.id} className="rounded-xl border border-border p-3 gap-1">
              <View className="flex-row items-center justify-between gap-2">
                <UText className="text-sm font-semibold">{address.label || 'Address'}</UText>
                {address.isDefault && <Badge tone="info">Default</Badge>}
              </View>
              <UText variant="caption">
                {address.addressLine} · {address.district}
                {address.upazila ? `, ${address.upazila}` : ''}
              </UText>
            </View>
          ))}
        </SectionCard>

        {canViewHistory && (
          <SectionCard title="Recent orders">
            {data.orders.length === 0 && <UText variant="caption">No orders in this store scope.</UText>}
            {data.orders.map((order) => (
              <Pressable
                key={order.id}
                onPress={() => router.push({ pathname: '/orders/[id]', params: { id: order.id } })}
                className="flex-row items-center justify-between gap-2 rounded-xl border border-border p-3 active:bg-muted"
              >
                <View className="flex-1 gap-0.5">
                  <UText className="text-sm font-semibold">{order.code}</UText>
                  <UText variant="caption">{formatDateTime(order.createdAt)} · {order.store?.name}</UText>
                </View>
                <Badge tone={statusTone(order.internalStatus)}>{order.internalStatus.replace(/_/g, ' ')}</Badge>
              </Pressable>
            ))}
            <UText variant="caption">Showing the latest 25 for this store scope.</UText>
          </SectionCard>
        )}
      </ScrollView>

      <View className="absolute bottom-0 left-0 right-0 border-t border-border bg-card px-4 py-3 flex-row gap-2">
        {!isArchived && canEdit && (
          <Button
            className="flex-1"
            variant="outline"
            icon={<Pencil size={16} color="#101828" />}
            onPress={() => router.push({ pathname: '/customers/[id]/edit', params: { id: customerId } })}
          >
            Edit
          </Button>
        )}
        {!isArchived && canArchive && (
          <Button
            variant="outline"
            onPress={() => {
              setReason('');
              setError(null);
              setDialog('archive');
            }}
          >
            Archive
          </Button>
        )}
        {isArchived && canArchive && (
          <Button
            className="flex-1"
            loading={restore.isPending}
            onPress={() =>
              restore.mutate(undefined, {
                onError: (err) => setError(err instanceof ApiError ? err.message : 'Could not restore.'),
              })
            }
          >
            Restore
          </Button>
        )}
        {isArchived && canDelete && (
          <Button
            variant="destructive"
            icon={<Trash2 size={16} color="#FFFFFF" />}
            onPress={() => {
              setReason('');
              setError(null);
              setDialog('delete');
            }}
          >
            Delete
          </Button>
        )}
      </View>

      <Dialog
        open={dialog !== null}
        onClose={() => setDialog(null)}
        title={dialog === 'archive' ? 'Archive customer?' : 'Delete customer?'}
        footer={
          <View className="gap-2">
            <Button variant="destructive" loading={archive.isPending || del.isPending} onPress={runReasonAction}>
              {dialog === 'archive' ? 'Archive' : 'Delete'}
            </Button>
            <Button variant="outline" onPress={() => setDialog(null)}>
              Cancel
            </Button>
          </View>
        }
      >
        <UText variant="caption">
          {dialog === 'archive'
            ? 'Archiving hides the customer from new orders; history is kept. The reason is audited.'
            : 'Deleting is only allowed with no order history — otherwise the backend returns 409. The reason is audited.'}
        </UText>
        <Field label="Reason" required>
          <Textarea value={reason} onChangeText={setReason} maxLength={500} />
        </Field>
        {error && <UText className="text-destructive text-sm">{error}</UText>}
      </Dialog>
    </View>
  );
}
