'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { Plus, Tags, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { OrderLabelBadge, type OrderLabelDisplay } from '@/features/orders/ui/components//order-label-badges';
import { addOrderLabelAction, removeOrderLabelAction } from '@/features/orders/server/actions';
import { cn } from '@/lib/utils';
import type { OrderLabelType } from '@/features/orders/application/queries/order-labels';

const LABEL_TYPE_OPTIONS: Array<{ value: OrderLabelType; label: string }> = [
  { value: 'danger', label: 'Danger' },
  { value: 'attention', label: 'Attention' },
  { value: 'positive', label: 'Positive' },
  { value: 'general', label: 'General' },
];

export function OrderLabelManager({
  orderId,
  orderCode,
  labels,
  canManage,
}: {
  orderId: string;
  orderCode: string;
  labels: OrderLabelDisplay[];
  canManage: boolean;
}) {
  const router = useRouter();
  const [text, setText] = React.useState('');
  const [type, setType] = React.useState<OrderLabelType>('general');
  const [pending, setPending] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [adding, setAdding] = React.useState(false);
  const inputRef = React.useRef<HTMLInputElement>(null);

  const startAdding = () => {
    setAdding(true);
    // The input only exists once the form is open, so focus the next frame.
    window.setTimeout(() => inputRef.current?.focus(), 0);
  };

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
    <section aria-label={`Labels for ${orderCode}`} className="space-y-3 rounded-xl border bg-card px-4 py-3">
      <div className="flex min-w-0 items-center gap-2">
        <Tags className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        <h2 className="text-sm font-semibold">Order labels</h2>
        {labels.length > 0 ? <span className="text-xs text-muted-foreground">{labels.length}</span> : null}
        {canManage ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="ml-auto sm:hidden"
            onClick={startAdding}
            aria-expanded={adding}
          >
            <Plus className="size-4" /> Add
          </Button>
        ) : null}
      </div>
      {labels.length > 0 ? (
        <div className="flex min-w-0 flex-wrap gap-2">
          {labels.map((label) => (
            <span key={label.id} className="inline-flex min-w-0 max-w-full items-center gap-1 rounded-full">
              <OrderLabelBadge text={label.text} type={label.type} />
              {label.source === 'SYSTEM' ? (
                <span className="sr-only">System-generated</span>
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
        <form onSubmit={(event) => void add(event)} className={cn('gap-2 sm:grid sm:grid-cols-[minmax(0,1fr)_160px_auto]', adding ? 'grid' : 'hidden')}>
          <Input
            ref={inputRef}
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
          <Button type="button" variant="ghost" className="sm:hidden" onClick={() => setAdding(false)}>Done</Button>
        </form>
      ) : null}
    </section>
  );
}
