import { useState } from 'react';
import { View } from 'react-native';
import { router } from 'expo-router';
import { ApiError } from '@/api/client';
import { can } from '@/lib/permissions';
import { useAuth } from '@/store/auth';
import { statusLabel } from '@/lib/status';
import { changeableTargets, permissionForTransition } from '@/features/orders/status';
import { useCancelOrder, useChangeOrderStatus, useDeleteOrder, useRefreshOrderVersion } from '@/features/orders/api';
import type { OrderDetail } from '@/api/types';
import { Button, UText } from '@/components/ui/primitives';
import { Field, SwitchField, Textarea } from '@/components/ui/inputs';
import { Dialog, Sheet } from '@/components/ui/overlays';

/**
 * Internal status transitions for one order: pick a target, add a reason when
 * required, and use the override path only when the permission allows it.
 * The backend re-validates the transition matrix and permissions either way.
 */
export function StatusSheet({
  order,
  open,
  onClose,
}: {
  order: OrderDetail;
  open: boolean;
  onClose: () => void;
}) {
  const me = useAuth((s) => s.me);
  const changeStatus = useChangeOrderStatus(order.id);
  const refreshVersion = useRefreshOrderVersion(order.id);

  const [target, setTarget] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const [override, setOverride] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const targets = changeableTargets(order.internalStatus);
  const canOverride = can(me, 'orders.status.override');

  const allowedTargets = targets.filter((status) => {
    const needed = permissionForTransition(status, false);
    return can(me, needed) || can(me, 'orders.status.override');
  });

  const submit = (status: string) => {
    setError(null);
    const needed = permissionForTransition(status, false);
    const usingOverride = !can(me, needed) && can(me, 'orders.status.override');
    changeStatus.mutate(
      { status, reason: reason.trim() || null, override: usingOverride || override },
      {
        onSuccess: () => {
          setTarget(null);
          setReason('');
          setOverride(false);
          onClose();
        },
        onError: (err) => {
          if (err instanceof ApiError && err.status === 409) {
            setError(`${err.message} Pull the latest version and try again.`);
            refreshVersion.mutate();
          } else {
            setError(err instanceof ApiError ? err.message : 'Could not change the status.');
          }
        },
      },
    );
  };

  if (target) {
    const needsReason = target === 'CANCELLED' || override;
    return (
      <Sheet
        open={open}
        onClose={() => {
          setTarget(null);
          setError(null);
        }}
        title={`Change status → ${statusLabel(target)}`}
        footer={
          <View className="gap-2">
            <Button
              variant={target === 'CANCELLED' ? 'destructive' : 'primary'}
              loading={changeStatus.isPending}
              onPress={() => submit(target)}
            >
              Confirm {statusLabel(target)}
            </Button>
            <Button variant="outline" onPress={() => setTarget(null)}>
              Back
            </Button>
          </View>
        }
      >
        <View className="gap-4">
          {order.version != null && (
            <UText variant="caption">
              Current status: {statusLabel(order.internalStatus)} · version {order.version}
            </UText>
          )}
          {needsReason && (
            <Field label="Reason" required={target === 'CANCELLED'} hint="Required for cancellations and overrides.">
              <Textarea value={reason} onChangeText={setReason} placeholder="Why is this changing?" maxLength={500} />
            </Field>
          )}
          {canOverride && (
            <SwitchField checked={override} onToggle={setOverride} label="Force this transition (override)" />
          )}
          {error && (
            <View className="rounded-xl border border-destructive/40 bg-[#FEF3F2] px-3 py-2.5">
              <UText className="text-destructive text-sm">{error}</UText>
            </View>
          )}
          <UText variant="caption">v{order.version} will be checked — re-read the order if the server reports a conflict.</UText>
        </View>
      </Sheet>
    );
  }

  return (
    <Sheet open={open} onClose={onClose} title={`Status — ${statusLabel(order.internalStatus)}`}>
      <View className="gap-2">
        {allowedTargets.length === 0 && (
          <UText variant="caption">No manual transitions are available from this status.</UText>
        )}
        {allowedTargets.map((status) => (
          <Button
            key={status}
            variant={status === 'CANCELLED' ? 'destructive' : 'secondary'}
            size="md"
            className="justify-start"
            onPress={() => setTarget(status)}
          >
            {statusLabel(status)}
          </Button>
        ))}
        {targets.length > allowedTargets.length && (
          <UText variant="caption" className="mt-1">
            {targets.length - allowedTargets.length} transition(s) hidden — your role lacks the required permission.
          </UText>
        )}
        {error && <UText variant="caption" className="text-destructive">{error}</UText>}
      </View>
    </Sheet>
  );
}

/** Cancel (with reason) and permanently-delete actions for a cancelled order. */
export function OrderDangerActions({ order, onDone }: { order: OrderDetail; onDone?: () => void }) {
  const me = useAuth((s) => s.me);
  const cancel = useCancelOrder(order.id);
  const remove = useDeleteOrder(order.id);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);

  const isCancelled = order.internalStatus === 'CANCELLED';

  const runCancel = () => {
    setError(null);
    if (reason.trim().length < 5) {
      setError('Provide at least 5 characters.');
      return;
    }
    cancel.mutate(reason.trim(), {
      onSuccess: () => {
        setCancelOpen(false);
        setReason('');
        onDone?.();
      },
      onError: (err) => setError(err instanceof ApiError ? err.message : 'Could not cancel the order.'),
    });
  };

  const runDelete = () => {
    setError(null);
    if (reason.trim().length < 5) {
      setError('Provide at least 5 characters.');
      return;
    }
    remove.mutate(reason.trim(), {
      onSuccess: () => {
        setDeleteOpen(false);
        router.back();
      },
      onError: (err) => setError(err instanceof ApiError ? err.message : 'Could not delete the order.'),
    });
  };

  return (
    <View className="gap-2">
      {!isCancelled && can(me, 'orders.cancel') && (
        <Button variant="outline" className="justify-start" onPress={() => setCancelOpen(true)}>
          Cancel order
        </Button>
      )}
      {isCancelled && can(me, 'orders.delete') && (
        <Button variant="destructive" className="justify-start" onPress={() => setDeleteOpen(true)}>
          Delete cancelled order permanently
        </Button>
      )}

      <Dialog
        open={cancelOpen}
        onClose={() => {
          setCancelOpen(false);
          setError(null);
        }}
        title="Cancel this order?"
        footer={
          <View className="gap-2 mt-1">
            <Button variant="destructive" loading={cancel.isPending} onPress={runCancel}>
              Cancel order
            </Button>
            <Button
              variant="outline"
              onPress={() => {
                setCancelOpen(false);
                setError(null);
              }}
            >
              Keep order
            </Button>
          </View>
        }
      >
        <UText variant="caption">
          Stock reservations are released. The reason is recorded in the audit trail.
        </UText>
        <Field label="Reason" required error={error ?? undefined}>
          <Textarea value={reason} onChangeText={setReason} placeholder="Why is this order being cancelled?" maxLength={500} />
        </Field>
      </Dialog>

      <Dialog
        open={deleteOpen}
        onClose={() => {
          setDeleteOpen(false);
          setError(null);
        }}
        title="Delete permanently?"
        footer={
          <View className="gap-2 mt-1">
            <Button variant="destructive" loading={remove.isPending} onPress={runDelete}>
              Delete forever
            </Button>
            <Button
              variant="outline"
              onPress={() => {
                setDeleteOpen(false);
                setError(null);
              }}
            >
              Keep record
            </Button>
          </View>
        }
      >
        <UText variant="caption">Only a cancelled order can be deleted, and the server enforces that rule.</UText>
        <Field label="Reason" required error={error ?? undefined}>
          <Textarea value={reason} onChangeText={setReason} placeholder="Why is this record being removed?" maxLength={500} />
        </Field>
      </Dialog>
    </View>
  );
}
