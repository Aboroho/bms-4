import { useState } from 'react';
import { ScrollView, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { ApiError } from '@/api/client';
import { formatDateTime } from '@/lib';
import { can } from '@/lib/permissions';
import { useAuth } from '@/store/auth';
import { useCancelTransfer, useReceiveTransfer, useSendTransfer, useTransferDetail } from '@/features/transfers/api';
import { TRANSFER_STATUS_LABELS, statusTone } from '@/lib/status';
import { AppHeader, DetailRow, SectionCard } from '@/components/shared/layout';
import { Badge, Dialog, Sheet, Spinner } from '@/components/ui/overlays';
import { Button, UText } from '@/components/ui/primitives';
import { Field, Input, Textarea } from '@/components/ui/inputs';
import { ErrorState } from '@/components/shared/states';

export default function TransferDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const transferId = String(id);
  const me = useAuth((s) => s.me);

  const transfer = useTransferDetail(transferId);
  const send = useSendTransfer(transferId);
  const receive = useReceiveTransfer(transferId);
  const cancel = useCancelTransfer(transferId);

  const [sendOpen, setSendOpen] = useState(false);
  const [sendNote, setSendNote] = useState('');
  const [receiveOpen, setReceiveOpen] = useState(false);
  const [receiveNote, setReceiveNote] = useState('');
  const [receivedQtys, setReceivedQtys] = useState<Record<string, string>>({});
  const [cancelOpen, setCancelOpen] = useState(false);
  const [cancelReason, setCancelReason] = useState('');
  const [error, setError] = useState<string | null>(null);

  if (transfer.isLoading || !transfer.data) {
    return (
      <View className="flex-1 bg-background">
        <AppHeader title="Transfer" />
        {transfer.isError ? <ErrorState error={transfer.error} onRetry={() => transfer.refetch()} /> : <Spinner />}
      </View>
    );
  }

  const data = transfer.data;
  const isDraft = data.status === 'DRAFT';
  const inTransit = data.status === 'IN_TRANSIT';
  const canCreate = can(me, 'transfers.create');
  const canReceive = can(me, 'transfers.receive');

  const submitReceive = () => {
    setError(null);
    const lines = data.lines.map((line) => ({
      lineId: line.id,
      receivedQuantity: Number(receivedQtys[line.id] ?? line.receivedQuantity ?? line.quantity),
    }));
    if (lines.some((line) => !Number.isInteger(line.receivedQuantity) || line.receivedQuantity < 0)) {
      setError('Quantities must be whole numbers (0 or more).');
      return;
    }
    receive.mutate(
      { expectedVersion: data.version, receiveNote: receiveNote.trim() || null, lines },
      {
        onSuccess: () => setReceiveOpen(false),
        onError: (err) => setError(err instanceof ApiError ? err.message : 'Could not receive the transfer.'),
      },
    );
  };

  return (
    <View className="flex-1 bg-background">
      <AppHeader title={data.code} subtitle={`${TRANSFER_STATUS_LABELS[data.status] ?? data.status} · v${data.version}`} />

      <ScrollView contentContainerStyle={{ padding: 16, gap: 12, paddingBottom: 120 }}>
        {error && (
          <View className="rounded-xl border border-destructive/40 bg-[#FEF3F2] px-3 py-2.5">
            <UText className="text-destructive text-sm">{error}</UText>
          </View>
        )}

        <SectionCard title="Route">
          <View className="flex-row items-center justify-between gap-2">
            <Badge tone={statusTone(data.status)}>{TRANSFER_STATUS_LABELS[data.status] ?? data.status}</Badge>
          </View>
          <DetailRow label="From" value={data.fromStore?.name} />
          <DetailRow label="To" value={data.toStore?.name} />
          <DetailRow label="Note" value={data.note ?? undefined} />
          <DetailRow label="Created" value={formatDateTime(data.createdAt)} />
          <DetailRow label="Sent" value={data.sentAt ? formatDateTime(data.sentAt) : undefined} />
          <DetailRow label="Received" value={data.receivedAt ? formatDateTime(data.receivedAt) : undefined} />
        </SectionCard>

        <SectionCard title={`Lines (${data.lines.length})`}>
          {data.lines.map((line) => (
            <View key={line.id} className="flex-row items-center justify-between gap-2 py-1.5 border-b border-border">
              <View className="flex-1 gap-0.5">
                <UText className="text-sm font-medium" numberOfLines={1}>
                  {line.stockItem?.product?.title ?? 'Item'}
                  {line.stockItem?.variantLabel ? ` · ${line.stockItem.variantLabel}` : ''}
                </UText>
                <UText variant="caption">{line.stockItem?.sku ?? ''}</UText>
              </View>
              <View className="items-end">
                <UText className="text-sm font-bold">
                  {line.quantity} → {line.receivedQuantity ?? '—'}
                </UText>
                <UText variant="caption">sent / received</UText>
              </View>
            </View>
          ))}
        </SectionCard>
      </ScrollView>

      <View className="absolute bottom-0 left-0 right-0 border-t border-border bg-card px-4 py-3 flex-row gap-2">
        {isDraft && canCreate && (
          <>
            <Button
              className="flex-1"
              loading={send.isPending}
              onPress={() => {
                setSendNote('');
                setError(null);
                setSendOpen(true);
              }}
            >
              Send
            </Button>
            <Button
              variant="outline"
              onPress={() => router.push({ pathname: '/transfers/[id]/edit', params: { id: transferId } })}
            >
              Edit
            </Button>
            <Button
              variant="outline"
              labelClassName="text-destructive"
              onPress={() => {
                setCancelReason('');
                setError(null);
                setCancelOpen(true);
              }}
            >
              Cancel
            </Button>
          </>
        )}
        {inTransit && canReceive && (
          <Button
            className="flex-1"
            onPress={() => {
              setReceivedQtys({});
              setError(null);
              setReceiveOpen(true);
            }}
          >
            Receive transfer
          </Button>
        )}
        {data.status === 'RECEIVED' && (
          <UText variant="caption" className="text-center flex-1">
            Fully received — no further actions.
          </UText>
        )}
        {data.status === 'CANCELLED' && (
          <UText variant="caption" className="text-center flex-1">
            This transfer was cancelled.
          </UText>
        )}
      </View>

      {/* Send */}
      <Sheet
        open={sendOpen}
        onClose={() => setSendOpen(false)}
        title="Send transfer?"
        footer={
          <Button
            loading={send.isPending}
            onPress={() =>
              send.mutate(
                { expectedVersion: data.version, sendNote: sendNote.trim() || null },
                {
                  onSuccess: () => setSendOpen(false),
                  onError: (err) => setError(err instanceof ApiError ? err.message : 'Could not send.'),
                },
              )
            }
          >
            Send now
          </Button>
        }
      >
        <View className="gap-4">
          <UText variant="caption">
            Sending deducts the quantities from this store and marks them in transit. Version {data.version} is checked.
          </UText>
          <Field label="Send note (optional)">
            <Textarea value={sendNote} onChangeText={setSendNote} maxLength={500} />
          </Field>
          {error && <UText className="text-destructive text-sm">{error}</UText>}
        </View>
      </Sheet>

      {/* Receive */}
      <Sheet
        open={receiveOpen}
        onClose={() => setReceiveOpen(false)}
        title="Receive transfer"
        footer={
          <Button loading={receive.isPending} onPress={submitReceive}>
            Receive stock
          </Button>
        }
      >
        <View className="gap-4">
          <UText variant="caption">
            Enter what actually arrived — shortfalls are recorded honestly. Omit a line to receive it in full.
          </UText>
          {data.lines.map((line) => (
            <View key={line.id} className="rounded-xl border border-border p-3 gap-2">
              <UText className="font-medium" numberOfLines={1}>
                {line.stockItem?.product?.title ?? line.stockItem?.sku ?? 'Item'} · sent {line.quantity}
              </UText>
              <Field label="Received quantity">
                <Input
                  value={receivedQtys[line.id] ?? String(line.receivedQuantity ?? line.quantity)}
                  onChangeText={(value) => setReceivedQtys((current) => ({ ...current, [line.id]: value }))}
                  keyboardType="number-pad"
                />
              </Field>
            </View>
          ))}
          <Field label="Receive note (optional)">
            <Textarea value={receiveNote} onChangeText={setReceiveNote} maxLength={500} />
          </Field>
          {error && <UText className="text-destructive text-sm">{error}</UText>}
        </View>
      </Sheet>

      {/* Cancel */}
      <Dialog
        open={cancelOpen}
        onClose={() => setCancelOpen(false)}
        title="Cancel draft transfer?"
        footer={
          <View className="gap-2">
            <Button
              variant="destructive"
              loading={cancel.isPending}
              onPress={() => {
                if (cancelReason.trim().length < 5) {
                  setError('Provide at least 5 characters.');
                  return;
                }
                cancel.mutate(
                  { expectedVersion: data.version, reason: cancelReason.trim() },
                  {
                    onSuccess: () => setCancelOpen(false),
                    onError: (err) => setError(err instanceof ApiError ? err.message : 'Could not cancel.'),
                  },
                );
              }}
            >
              Cancel transfer
            </Button>
            <Button variant="outline" onPress={() => setCancelOpen(false)}>
              Keep draft
            </Button>
          </View>
        }
      >
        <UText variant="caption">Only a draft can be cancelled; the reason is audited.</UText>
        <Field label="Reason" required>
          <Textarea value={cancelReason} onChangeText={setCancelReason} maxLength={500} />
        </Field>
      </Dialog>
    </View>
  );
}
