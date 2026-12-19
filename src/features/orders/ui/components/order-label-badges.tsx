import { Badge } from '@/components/ui/badge';
import type { OrderLabelType } from '@/features/orders/application/queries/order-labels';
import { cn } from '@/lib/utils';

export type OrderLabelDisplay = {
  id: string;
  text: string;
  type: OrderLabelType;
  source: 'MANUAL' | 'SYSTEM';
};

const LABEL_STYLES: Record<OrderLabelType, string> = {
  danger: 'border-destructive/35 bg-destructive/10 text-destructive',
  attention: 'border-warning/35 bg-warning/10 text-warning-foreground',
  positive: 'border-success/35 bg-success/10 text-success',
  general: 'border-border bg-muted/60 text-muted-foreground',
};

export function OrderLabelBadge({ text, type, className }: { text: string; type: OrderLabelType; className?: string }) {
  return (
    <Badge
      variant="outline"
      title={`${type[0]!.toUpperCase()}${type.slice(1)} label`}
      className={cn('max-w-full whitespace-normal break-words px-2 py-1 text-[11px] leading-tight', LABEL_STYLES[type], className)}
    >
      {text}
    </Badge>
  );
}

export function OrderLabelBadges({ labels, className }: { labels: OrderLabelDisplay[]; className?: string }) {
  if (labels.length === 0) return null;
  return (
    <div className={cn('flex min-w-0 flex-wrap gap-1.5', className)} aria-label="Order labels">
      {labels.map((label) => <OrderLabelBadge key={label.id} text={label.text} type={label.type} />)}
    </div>
  );
}
