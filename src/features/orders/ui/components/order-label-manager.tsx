'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { Plus, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { ResponsiveDialog } from '@/components/shared/responsive-dialog';
import { OrderLabelBadge, type OrderLabelDisplay } from '@/features/orders/ui/components//order-label-badges';
import { addOrderLabelAction, removeOrderLabelAction } from '@/features/orders/server/actions';
import type { OrderLabelType } from '@/features/orders/application/queries/order-labels';

const LABEL_TYPE_OPTIONS: Array<{ value: OrderLabelType; label: string }> = [
  { value: 'danger', label: 'Danger' },
  { value: 'attention', label: 'Attention' },
  { value: 'positive', label: 'Positive' },
  { value: 'general', label: 'General' },
];

/**
 * The order-label management itself: existing labels (with their types and a
 * visible System caption for generated ones) plus add/remove for users who
 * hold `orders.labels.manage`. Users without that permission still see the
 * labels read-only. Both writes go through the existing server actions and
 * keep their error handling.
 */
export function OrderLabelManagerContent({
  orderId,
  labels,
  canManage,
}: {
  orderId: string;
  labels: OrderLabelDisplay[];
  canManage: boolean;
}) {
  const router = useRouter();
  const [text, setText] = React.useState('');
  const [type, setType] = React.useState<OrderLabelType>('general');
  const [pending, setPending] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const add = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const value = text.trim();
    if (!value) {
      setError('Enter a label.');
      return;
    }
    setPending(true);
    setError(null);
    const result = await addOrderLabelAction({ orderId, text: value, type });
    setPending(false);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    setText('');
    toast.success(result.data.created ? 'Order label added.' : 'That label is already on this order.');
    router.refresh();
  };

  const remove = async (label: OrderLabelDisplay) => {
    setPending(true);
    setError(null);
    const result = await removeOrderLabelAction({ orderId, labelId: label.id });
    setPending(false);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    toast.success('Order label removed.');
    router.refresh();
  };

  return (
    <div className="space-y-3">
      {labels.length > 0 ? (
        <div className="flex min-w-0 flex-wrap items-start gap-2">
          {labels.map((label) => (
            <span key={label.id} className="inline-flex min-w-0 max-w-full items-center gap-1 rounded-full">
              <OrderLabelBadge text={label.text} type={label.type} />
              {label.source === 'SYSTEM' ? (
                <span className="rounded-full bg-muted px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide text-muted-foreground" title="System-generated label">
                  System
                </span>
              ) : canManage ? (
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  className="size-7 shrink-0 rounded-full text-muted-foreground hover:text-destructive"
                  aria-label={`Remove label ${label.text}`}
                  disabled={pending}
                  onClick={() => void remove(label)}
                >
                  <X className="size-3.5" aria-hidden="true" />
                </Button>
              ) : null}
            </span>
          ))}
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">No labels</p>
      )}
      {error ? <p className="text-xs font-medium text-destructive" role="alert">{error}</p> : null}
      {canManage ? (
        <form onSubmit={(event) => void add(event)} className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_160px_auto]">
          <Input
            value={text}
            onChange={(event) => setText(event.target.value)}
            maxLength={100}
            placeholder="Add a custom label"
            aria-label="New order label"
            disabled={pending}
          />
          <Select value={type} onValueChange={(value) => setType(value as OrderLabelType)} disabled={pending}>
            <SelectTrigger aria-label="Label type"><SelectValue /></SelectTrigger>
            <SelectContent>
              {LABEL_TYPE_OPTIONS.map((option) => <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>)}
            </SelectContent>
          </Select>
          <Button type="submit" disabled={pending || !text.trim()} loading={pending}>
            <Plus className="size-4" /> Add label
          </Button>
        </form>
      ) : null}
    </div>
  );
}

/**
 * Order label management, opened from the order action bar's overflow menu.
 * A responsive dialog on desktop, a bottom sheet on mobile.
 */
export function OrderLabelDialog({
  orderId,
  orderCode,
  labels,
  canManage,
  open,
  onOpenChange,
}: {
  orderId: string;
  orderCode: string;
  labels: OrderLabelDisplay[];
  canManage: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <ResponsiveDialog mobileDefaultHeight={0.55}
      open={open}
      onOpenChange={onOpenChange}
      title="Order labels"
      description={`Labels for ${orderCode}.${canManage ? '' : ' You can view these labels but not change them.'}`}
      maxWidth="sm:max-w-md"
      footer={
        <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Done</Button>
      }
    >
      <div className="py-1">
        <OrderLabelManagerContent orderId={orderId} labels={labels} canManage={canManage} />
      </div>
    </ResponsiveDialog>
  );
}
