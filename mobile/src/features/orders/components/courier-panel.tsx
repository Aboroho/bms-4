import { useState } from 'react';
import { Pressable, View } from 'react-native';
import { ExternalLink } from 'lucide-react-native';
import { ApiError } from '@/api/client';
import { can } from '@/lib/permissions';
import { useAuth } from '@/store/auth';
import { formatDateTime, formatMoney } from '@/lib';
import { statusLabel, statusTone } from '@/lib/status';
import {
  useBookConsignment,
  useCancelConsignment,
  useManualTracking,
  useSyncCourierStatus,
} from '@/features/orders/api';
import type { OrderDetail } from '@/api/types';
import { Button, UText } from '@/components/ui/primitives';
import { Field, Input, Select, Textarea } from '@/components/ui/inputs';
import { Badge, Dialog, Sheet } from '@/components/ui/overlays';
import { DetailRow, SectionCard } from '@/components/shared/layout';

/**
 * Courier tab: consignment state plus booking, manual tracking, status sync
 * and cancellation — all straight through the documented courier actions.
 */
export function CourierPanel({ order }: { order: OrderDetail }) {
  const me = useAuth((s) => s.me);
  const canCourier = can(me, 'orders.courier');
  const consignment = order.consignment;

  const book = useBookConsignment(order.id);
  const manual = useManualTracking(order.id);
  const cancelConsignment = useCancelConsignment(order.id);
  const sync = useSyncCourierStatus(order.id);

  const [bookOpen, setBookOpen] = useState(false);
  const [manualOpen, setManualOpen] = useState(false);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [syncNote, setSyncNote] = useState<string | null>(null);

  const [recipientName, setRecipientName] = useState(order.customerName ?? '');
  const [recipientPhone, setRecipientPhone] = useState(order.customerPhone ?? '');
  const [recipientAddress, setRecipientAddress] = useState(
    [order.deliveryAddress, order.deliveryDistrict].filter(Boolean).join(', ') ?? '',
  );
  const [codAmount, setCodAmount] = useState(order.customerCollectable ?? '0');
  const [provider, setProvider] = useState('steadfast');

  const [trackingCode, setTrackingCode] = useState('');
  const [consignmentId, setConsignmentId] = useState('');
  const [manualReason, setManualReason] = useState('');
  const [cancelReason, setCancelReason] = useState('');

  const submitBook = () => {
    setError(null);
    book.mutate(
      { provider, recipientName, recipientPhone, recipientAddress, codAmount },
      {
        onSuccess: () => setBookOpen(false),
        onError: (err) => setError(err instanceof ApiError ? err.message : 'Booking failed.'),
      },
    );
  };

  const submitManual = () => {
    setError(null);
    manual.mutate(
      {
        trackingCode: trackingCode.trim(),
        consignmentId: consignmentId.trim() || null,
        reason: manualReason.trim(),
      },
      {
        onSuccess: () => setManualOpen(false),
        onError: (err) => setError(err instanceof ApiError ? err.message : 'Could not save tracking.'),
      },
    );
  };

  const submitCancel = () => {
    setError(null);
    cancelConsignment.mutate(cancelReason.trim(), {
      onSuccess: () => setCancelOpen(false),
      onError: (err) => setError(err instanceof ApiError ? err.message : 'Could not cancel the consignment.'),
    });
  };

  return (
    <View className="gap-3">
      <SectionCard title="Consignment">
        {consignment ? (
          <>
            <View className="flex-row items-center gap-2">
              <Badge tone={statusTone(consignment.status)}>{statusLabel(consignment.status)}</Badge>
              <Badge>{consignment.provider}</Badge>
            </View>
            <DetailRow label="Tracking code" value={consignment.trackingCode ?? '—'} mono />
            <DetailRow label="Consignment ID" value={consignment.consignmentId ?? '—'} mono />
            <DetailRow label="COD amount" value={consignment.codAmount ? formatMoney(consignment.codAmount) : undefined} />
            <DetailRow label="Booked" value={consignment.submittedAt ? formatDateTime(consignment.submittedAt) : undefined} />
            {consignment.trackingUrl && (
              <Pressable className="flex-row items-center gap-1.5 py-1" onPress={() => {}}>
                <ExternalLink size={14} color="#1D4ED8" />
                <UText className="text-primary text-xs font-semibold">Tracking link available</UText>
              </Pressable>
            )}
          </>
        ) : (
          <UText variant="caption">This order has not been booked with a courier yet.</UText>
        )}
      </SectionCard>

      {syncNote && (
        <View className="rounded-xl border border-border bg-card px-4 py-3">
          <UText variant="caption">{syncNote}</UText>
        </View>
      )}

      <View className="gap-2">
        {canCourier && !consignment && (
          <Button onPress={() => setBookOpen(true)}>Book courier</Button>
        )}
        <View className="flex-row gap-2">
          {canCourier && (
            <Button variant="outline" size="sm" className="flex-1" onPress={() => setManualOpen(true)}>
              Manual tracking
            </Button>
          )}
          {canCourier && (
            <Button
              variant="outline"
              size="sm"
              className="flex-1"
              loading={sync.isPending}
              onPress={() => {
                setSyncNote(null);
                sync.mutate(undefined, {
                  onSuccess: (result) =>
                    setSyncNote(
                      result.changed
                        ? `Synced: status is now ${statusLabel(result.status)}.`
                        : (result.note ?? `No change — still ${statusLabel(result.status)}.`),
                    ),
                  onError: (err) => setSyncNote(err instanceof ApiError ? err.message : 'Sync failed.'),
                });
              }}
            >
              Sync status
            </Button>
          )}
          {canCourier && consignment && consignment.cancelledAt == null && (
            <Button variant="outline" size="sm" className="flex-1" onPress={() => setCancelOpen(true)}>
              Cancel booking
            </Button>
          )}
        </View>
      </View>

      {/* Book */}
      <Sheet
        open={bookOpen}
        onClose={() => {
          setBookOpen(false);
          setError(null);
        }}
        title="Book courier consignment"
        footer={
          <Button loading={book.isPending} onPress={submitBook}>
            Book consignment
          </Button>
        }
      >
        <View className="gap-4">
          <Field label="Provider" required>
            <Select
              value={provider}
              onChange={setProvider}
              options={[
                { value: 'steadfast', label: 'Steadfast' },
                { value: 'demo', label: 'Demo provider' },
                { value: 'manual', label: 'Manual' },
              ]}
            />
          </Field>
          <Field label="Recipient name" required>
            <Input value={recipientName} onChangeText={setRecipientName} />
          </Field>
          <Field label="Recipient phone" required>
            <Input value={recipientPhone} onChangeText={setRecipientPhone} keyboardType="phone-pad" />
          </Field>
          <Field label="Delivery address" required>
            <Textarea value={recipientAddress} onChangeText={setRecipientAddress} />
          </Field>
          <Field label="COD amount (BDT)" required hint="What the courier collects from the customer.">
            <Input value={codAmount} onChangeText={setCodAmount} keyboardType="decimal-pad" />
          </Field>
          {error && <UText className="text-destructive text-sm">{error}</UText>}
        </View>
      </Sheet>

      {/* Manual tracking */}
      <Sheet
        open={manualOpen}
        onClose={() => {
          setManualOpen(false);
          setError(null);
        }}
        title="Record manual tracking"
        footer={
          <Button loading={manual.isPending} onPress={submitManual} disabled={manualReason.trim().length < 5}>
            Save tracking
          </Button>
        }
      >
        <View className="gap-4">
          <UText variant="caption">Use this when a parcel was booked outside the integration.</UText>
          <Field label="Tracking code" required>
            <Input value={trackingCode} onChangeText={setTrackingCode} autoCapitalize="characters" />
          </Field>
          <Field label="Consignment ID (optional)">
            <Input value={consignmentId} onChangeText={setConsignmentId} />
          </Field>
          <Field label="Reason" required hint="Minimum 5 characters.">
            <Textarea value={manualReason} onChangeText={setManualReason} maxLength={500} />
          </Field>
          {error && <UText className="text-destructive text-sm">{error}</UText>}
        </View>
      </Sheet>

      {/* Cancel consignment */}
      <Dialog
        open={cancelOpen}
        onClose={() => setCancelOpen(false)}
        title="Cancel consignment?"
        footer={
          <View className="gap-2">
            <Button variant="destructive" loading={cancelConsignment.isPending} onPress={submitCancel}>
              Cancel booking
            </Button>
            <Button variant="outline" onPress={() => setCancelOpen(false)}>
              Keep booking
            </Button>
          </View>
        }
      >
        <UText variant="caption">Provider rules and order state are re-checked by the server.</UText>
        <Field label="Reason" required>
          <Textarea value={cancelReason} onChangeText={setCancelReason} maxLength={500} />
        </Field>
        {error && <UText className="text-destructive text-sm">{error}</UText>}
      </Dialog>
    </View>
  );
}
