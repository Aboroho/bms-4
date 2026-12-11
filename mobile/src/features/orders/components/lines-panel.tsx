import { useMemo, useState } from 'react';
import { View } from 'react-native';
import { ApiError } from '@/api/client';
import { can } from '@/lib/permissions';
import { useAuth } from '@/store/auth';
import { formatMoney } from '@/lib';
import { LINE_STATUS_LABELS, statusTone } from '@/lib/status';
import { allowedLineTransitions, ALLOCATABLE_TARGETS } from '@/features/orders/status';
import { useChangeLineAllocation } from '@/features/orders/api';
import type { OrderDetail, OrderLine } from '@/api/types';
import { Button, UText } from '@/components/ui/primitives';
import { Field, Input, Select, Textarea } from '@/components/ui/inputs';
import { Badge, Sheet } from '@/components/ui/overlays';
import { SectionCard } from '@/components/shared/layout';

const TARGET_PERMISSION: Record<string, 'orders.dispatch' | 'returns.manage' | 'exchanges.manage'> = {
  DELIVERED: 'orders.dispatch',
  RETURN_PROCESSING: 'returns.manage',
  RETURNED: 'returns.manage',
  DAMAGED: 'returns.manage',
  EXCHANGED: 'exchanges.manage',
};

function quantityMoved(line: OrderLine, target: string): number {
  switch (target) {
    case 'DELIVERED':
      return line.quantity - (line.returnedQuantity ?? 0) - (line.exchangedQuantity ?? 0) - (line.damagedQuantity ?? 0);
    case 'RETURNED':
      return line.returnedQuantity ?? 0;
    case 'DAMAGED':
      return line.damagedQuantity ?? 0;
    case 'EXCHANGED':
      return line.exchangedQuantity ?? 0;
    default:
      return line.quantity;
  }
}

/** One order line with its quantity-level Return & Delivery actions. */
function LineCard({ order, line, onAct }: { order: OrderDetail; line: OrderLine; onAct: (line: OrderLine) => void }) {
  const me = useAuth((s) => s.me);
  const targets = allowedLineTransitions(line.status).filter((target) =>
    (ALLOCATABLE_TARGETS as readonly string[]).includes(target),
  );
  const actionable = targets.filter((target) => can(me, TARGET_PERMISSION[target]) || can(me, 'orders.status.override'));

  return (
    <View className="rounded-xl border border-border p-3 gap-2">
      <View className="flex-row items-start gap-2">
        <View className="flex-1 gap-0.5">
          <UText className="font-semibold" numberOfLines={2}>
            {line.productTitle}
            {line.variantLabel ? ` · ${line.variantLabel}` : ''}
          </UText>
          <UText variant="caption">{line.sku}</UText>
        </View>
        <Badge tone={statusTone(line.status)}>{LINE_STATUS_LABELS[line.status] ?? line.status}</Badge>
      </View>

      <View className="flex-row items-center justify-between">
        <UText variant="caption">
          {line.quantity} × {formatMoney(line.unitPrice)}
        </UText>
        <UText className="text-sm font-bold">{formatMoney(line.lineTotal)}</UText>
      </View>

      {(line.returnedQuantity || 0) + (line.restockedQuantity || 0) + (line.damagedQuantity || 0) + (line.exchangedQuantity || 0) + (line.pendingInspectionQuantity || 0) > 0 && (
        <View className="flex-row flex-wrap gap-1.5">
          {(line.returnedQuantity ?? 0) > 0 && <Badge tone="danger">Returned {line.returnedQuantity}</Badge>}
          {(line.restockedQuantity ?? 0) > 0 && <Badge tone="success">Restocked {line.restockedQuantity}</Badge>}
          {(line.damagedQuantity ?? 0) > 0 && <Badge tone="danger">Damaged {line.damagedQuantity}</Badge>}
          {(line.exchangedQuantity ?? 0) > 0 && <Badge tone="info">Exchanged {line.exchangedQuantity}</Badge>}
          {(line.pendingInspectionQuantity ?? 0) > 0 && <Badge tone="warning">Inspect {line.pendingInspectionQuantity}</Badge>}
        </View>
      )}

      {actionable.length > 0 && (
        <Button variant="outline" size="sm" className="self-start" onPress={() => onAct(line)}>
          Record outcome…
        </Button>
      )}
    </View>
  );
}

/**
 * Lines tab: every line with quantity outcomes, plus the in-place allocation
 * sheet that records delivered / returned / damaged / exchanged quantities.
 */
export function LinesPanel({ order }: { order: OrderDetail }) {
  const [activeLine, setActiveLine] = useState<OrderLine | null>(null);
  const [target, setTarget] = useState<string>('DELIVERED');
  const [quantity, setQuantity] = useState('1');
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const allocation = useChangeLineAllocation(order.id);

  const targets = useMemo(
    () =>
      activeLine
        ? allowedLineTransitions(activeLine.status).filter((value) =>
            (ALLOCATABLE_TARGETS as readonly string[]).includes(value),
          )
        : [],
    [activeLine],
  );

  const open = (line: OrderLine) => {
    const lineTargets = allowedLineTransitions(line.status).filter((value) =>
      (ALLOCATABLE_TARGETS as readonly string[]).includes(value),
    );
    setActiveLine(line);
    const first = lineTargets[0] ?? 'DELIVERED';
    setTarget(first);
    setQuantity(String(Math.max(1, quantityMoved(line, first))));
    setReason('');
    setError(null);
  };

  const submit = () => {
    if (!activeLine) return;
    setError(null);
    const qty = Number(quantity);
    if (!Number.isInteger(qty) || qty <= 0) {
      setError('Enter a whole number greater than zero.');
      return;
    }
    allocation.mutate(
      {
        orderLineId: activeLine.id,
        expectedVersion: order.version,
        quantity: qty,
        targetStatus: target,
        reason: reason.trim() || null,
      },
      {
        onSuccess: () => setActiveLine(null),
        onError: (err) => {
          if (err instanceof ApiError && err.status === 409) {
            setError(`${err.message} Refresh the order and retry.`);
          } else {
            setError(err instanceof ApiError ? err.message : 'Could not record the outcome.');
          }
        },
      },
    );
  };

  return (
    <View className="gap-3">
      <SectionCard title={`${order.lines.length} line(s)`}>
        <View className="gap-2.5">
          {order.lines.map((line) => (
            <LineCard key={line.id} order={order} line={line} onAct={open} />
          ))}
        </View>
      </SectionCard>

      <Sheet
        open={activeLine != null}
        onClose={() => setActiveLine(null)}
        title="Record quantity outcome"
        footer={
          <Button loading={allocation.isPending} onPress={submit}>
            Save outcome
          </Button>
        }
      >
        <View className="gap-4">
          {activeLine && (
            <>
              <UText variant="caption">
                {activeLine.productTitle} · {activeLine.sku} · {activeLine.quantity} ordered
              </UText>
              <Field label="Outcome" required>
                <Select
                  value={target}
                  onChange={(value) => {
                    setTarget(value);
                    setQuantity(String(Math.max(1, quantityMoved(activeLine, value))));
                  }}
                  options={targets.map((value) => ({ value, label: LINE_STATUS_LABELS[value] ?? value }))}
                />
              </Field>
              <Field label="Quantity" required hint="The server validates this against what is actually outstanding.">
                <Input value={quantity} onChangeText={setQuantity} keyboardType="number-pad" />
              </Field>
              <Field label="Reason / note (optional)">
                <Textarea value={reason} onChangeText={setReason} maxLength={500} />
              </Field>
              {error && <UText className="text-destructive text-sm">{error}</UText>}
            </>
          )}
        </View>
      </Sheet>
    </View>
  );
}
