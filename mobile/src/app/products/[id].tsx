import { useState } from 'react';
import { Pressable, ScrollView, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { Image } from 'expo-image';
import { Archive, ArchiveRestore, Pencil, Wallet } from 'lucide-react-native';
import { ApiError } from '@/api/client';
import { formatDateTime, formatMoney } from '@/lib';
import { can } from '@/lib/permissions';
import { useAuth } from '@/store/auth';
import { useArchiveProduct, useProductDetail, useRestoreProduct, useSetProductCost } from '@/features/products/api';
import { useStoreContext } from '@/features/stores/api';
import { AppHeader, DetailRow, SectionCard } from '@/components/shared/layout';
import { Badge, Dialog, Sheet, Spinner } from '@/components/ui/overlays';
import { Button, IconButton, UText } from '@/components/ui/primitives';
import { Field, Input, Textarea } from '@/components/ui/inputs';
import { ErrorState } from '@/components/shared/states';

export default function ProductDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const productId = String(id);
  const me = useAuth((s) => s.me);
  const storeContext = useStoreContext();

  const product = useProductDetail(productId, storeContext.activeStoreId);
  const archive = useArchiveProduct(productId);
  const restore = useRestoreProduct(productId);
  const setCost = useSetProductCost(productId);

  const [archiveOpen, setArchiveOpen] = useState(false);
  const [archiveReason, setArchiveReason] = useState('');
  const [costOpen, setCostOpen] = useState(false);
  const [costItem, setCostItem] = useState<{ id: string; label: string } | null>(null);
  const [costValue, setCostValue] = useState('');
  const [costReason, setCostReason] = useState('');
  const [error, setError] = useState<string | null>(null);

  if (product.isLoading || !product.data) {
    return (
      <View className="flex-1 bg-background">
        <AppHeader title="Product" />
        {product.isError ? <ErrorState error={product.error} onRetry={() => product.refetch()} /> : <Spinner />}
      </View>
    );
  }

  const data = product.data;
  const info = data.product;
  const canEdit = can(me, 'products.edit');
  const canArchive = can(me, 'products.archive');
  const canRestore = can(me, 'products.restore');
  const canCost = can(me, 'costs.view');
  const isArchived = info.status === 'ARCHIVED';

  return (
    <View className="flex-1 bg-background">
      <AppHeader
        title={info.title}
        subtitle={info.baseSku}
        right={
          canEdit && !isArchived ? (
            <IconButton
              icon={<Pencil size={18} color="#1D4ED8" />}
              onPress={() => router.push({ pathname: '/products/[id]/edit', params: { id: productId } })}
            />
          ) : undefined
        }
      />

      <ScrollView contentContainerStyle={{ padding: 16, gap: 12, paddingBottom: 100 }}>
        <View className="rounded-2xl border border-border bg-card p-4 gap-3">
          <View className="flex-row gap-3">
            {info.primaryImage ? (
              <Image source={{ uri: info.primaryImage }} style={{ width: 84, height: 84, borderRadius: 16 }} contentFit="cover" transition={150} />
            ) : (
              <View className="h-[84px] w-[84px] rounded-2xl bg-muted items-center justify-center">
                <UText variant="caption">No image</UText>
              </View>
            )}
            <View className="flex-1 gap-1.5">
              <View className="flex-row flex-wrap gap-1.5">
                <Badge tone={info.status === 'ACTIVE' ? 'success' : info.status === 'ARCHIVED' ? 'danger' : 'neutral'}>
                  {info.status}
                </Badge>
                <Badge tone="info">{info.productType}</Badge>
              </View>
              <UText className="text-lg font-bold" numberOfLines={2}>
                {info.title}
              </UText>
              <UText variant="caption">
                {info.category?.name ?? 'Uncategorised'}
                {info.brand?.name ? ` · ${info.brand.name}` : ''}
              </UText>
            </View>
          </View>
          <View className="flex-row items-center justify-between border-t border-border pt-3">
            <View>
              <UText variant="caption">Selling price</UText>
              <UText className="text-xl font-extrabold">{formatMoney(info.sellingPrice)}</UText>
            </View>
            <View className="items-end">
              <UText variant="caption">Total stock</UText>
              <UText className="text-xl font-extrabold">{data.totalStock}</UText>
            </View>
          </View>
          {canCost && info.purchaseCost != null && (
            <UText variant="caption">Purchase cost: {formatMoney(info.purchaseCost)}</UText>
          )}
        </View>

        {/* Variants / stock items */}
        {(info.stockItems?.length ?? 0) > 0 && (
          <SectionCard title={`Variants & SKUs (${info.stockItems!.length})`}>
            {info.stockItems!.map((item) => {
              const balances = data.scopedBalances.filter((balance) => balance.stockItemId === item.id);
              const onHand = balances.reduce((sum, balance) => sum + balance.onHand, 0);
              return (
                <View key={item.id} className="rounded-xl border border-border p-3 gap-2">
                  <View className="flex-row items-center justify-between gap-2">
                    <View className="flex-1 gap-0.5">
                      <UText className="font-medium" numberOfLines={1}>
                        {item.sku}
                        {item.label ? ` · ${item.label}` : ''}
                      </UText>
                      <UText variant="caption">Price {formatMoney(item.sellingPrice ?? info.sellingPrice)}</UText>
                    </View>
                    <Badge tone={onHand > 0 ? 'success' : 'danger'}>{onHand} on hand</Badge>
                  </View>
                  {balances.map((balance) => (
                    <View key={balance.storeId} className="flex-row justify-between">
                      <UText variant="caption">{balance.storeName}</UText>
                      <UText variant="caption">
                        {balance.onHand} on hand · {balance.reserved} reserved
                      </UText>
                    </View>
                  ))}
                  {canCost && (
                    <Button
                      variant="ghost"
                      size="sm"
                      className="self-start"
                      icon={<Wallet size={14} color="#1D4ED8" />}
                      onPress={() => {
                        setCostItem({ id: item.id, label: item.sku });
                        setCostValue(item.purchaseCost ?? '');
                        setCostReason('');
                        setError(null);
                        setCostOpen(true);
                      }}
                    >
                      Set cost
                    </Button>
                  )}
                </View>
              );
            })}
          </SectionCard>
        )}

        {info.description && (
          <SectionCard title="Description">
            <UText variant="caption" className="text-foreground">
              {info.description}
            </UText>
          </SectionCard>
        )}

        {/* Recent movements */}
        <SectionCard title="Recent stock movements">
          {data.movements.length === 0 ? (
            <UText variant="caption">No movements recorded yet.</UText>
          ) : (
            <View className="gap-2.5">
              {data.movements.slice(0, 15).map((movement) => (
                <View key={movement.id} className="flex-row items-center justify-between gap-2">
                  <View className="flex-1 gap-0.5">
                    <UText className="text-sm font-medium" numberOfLines={1}>
                      {movement.movementType.replace(/_/g, ' ')} · {movement.quantity > 0 ? `+${movement.quantity}` : movement.quantity}
                    </UText>
                    <UText variant="caption" numberOfLines={1}>
                      {movement.stockItem?.sku} · {movement.store?.name}
                      {movement.reason ? ` · ${movement.reason}` : ''} · {formatDateTime(movement.createdAt)}
                    </UText>
                  </View>
                </View>
              ))}
            </View>
          )}
        </SectionCard>
      </ScrollView>

      {/* Action bar */}
      <View className="absolute bottom-0 left-0 right-0 border-t border-border bg-card px-4 py-3 flex-row gap-2">
        {canEdit && !isArchived && (
          <Button className="flex-1" onPress={() => router.push({ pathname: '/products/[id]/edit', params: { id: productId } })}>
            Edit product
          </Button>
        )}
        {canArchive && !isArchived && (
          <Button variant="outline" icon={<Archive size={16} color="#101828" />} onPress={() => { setArchiveReason(''); setError(null); setArchiveOpen(true); }}>
            Archive
          </Button>
        )}
        {canRestore && isArchived && (
          <Button
            variant="outline"
            icon={<ArchiveRestore size={16} color="#101828" />}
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
      </View>

      {error && (
        <View className="absolute bottom-20 left-4 right-4 rounded-xl border border-destructive/40 bg-[#FEF3F2] px-3 py-2.5">
          <UText className="text-destructive text-sm">{error}</UText>
        </View>
      )}

      {/* Archive dialog */}
      <Dialog
        open={archiveOpen}
        onClose={() => setArchiveOpen(false)}
        title="Archive product?"
        footer={
          <View className="gap-2">
            <Button
              variant="destructive"
              loading={archive.isPending}
              onPress={() => {
                if (archiveReason.trim().length < 5) {
                  setError('Provide at least 5 characters.');
                  return;
                }
                archive.mutate(archiveReason.trim(), {
                  onSuccess: () => setArchiveOpen(false),
                  onError: (err) => setError(err instanceof ApiError ? err.message : 'Could not archive.'),
                });
              }}
            >
              Archive
            </Button>
            <Button variant="outline" onPress={() => setArchiveOpen(false)}>
              Cancel
            </Button>
          </View>
        }
      >
        <UText variant="caption">Inventory and financial history are kept; the product just leaves the active catalogue.</UText>
        <Field label="Reason" required>
          <Textarea value={archiveReason} onChangeText={setArchiveReason} maxLength={500} />
        </Field>
      </Dialog>

      {/* Set cost sheet */}
      <Sheet
        open={costOpen}
        onClose={() => setCostOpen(false)}
        title={`Set purchase cost${costItem ? ` — ${costItem.label}` : ''}`}
        footer={
          <Button
            loading={setCost.isPending}
            onPress={() => {
              if (costReason.trim().length < 5) {
                setError('Provide a reason (5+ characters).');
                return;
              }
              setCost.mutate(
                { stockItemId: costItem?.id, cost: costValue.trim(), reason: costReason.trim() },
                {
                  onSuccess: () => setCostOpen(false),
                  onError: (err) => setError(err instanceof ApiError ? err.message : 'Could not set the cost.'),
                },
              );
            }}
          >
            Save cost
          </Button>
        }
      >
        <View className="gap-4">
          <Field label="New cost (BDT)">
            <Input value={costValue} onChangeText={setCostValue} keyboardType="decimal-pad" />
          </Field>
          <Field label="Reason" required hint="Recorded in cost history (5+ characters).">
            <Textarea value={costReason} onChangeText={setCostReason} maxLength={500} />
          </Field>
          {error && <UText className="text-destructive text-sm">{error}</UText>}
        </View>
      </Sheet>
    </View>
  );
}
