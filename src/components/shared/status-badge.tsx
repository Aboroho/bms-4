import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/utils';

/**
 * Status is never communicated by colour alone: every badge renders a text
 * label. Variants map to semantic tokens so both themes stay legible.
 */
export type StatusTone = 'default' | 'success' | 'warning' | 'destructive' | 'info' | 'muted' | 'secondary';

const TONE_BY_STATUS: Record<string, StatusTone> = {
  /*
   * Internal order statuses follow one scheme across the app: bad outcomes
   * (returned, cancelled, damaged) are red, half-finished ones (partial
   * delivery, mid-exchange, on hold) are amber, delivered is green, work in
   * flight is blue and nothing-started is neutral. Pending used to be amber,
   * which made an ordinary new order look like a problem.
   */
  PENDING: 'muted',
  PRE_ORDER: 'info',
  ON_HOLD: 'warning',
  CONFIRMED: 'info',
  READY_TO_DISPATCH: 'info',
  PACKAGED: 'info',
  DISPATCHED: 'info',
  DELIVERED: 'success',
  PARTIALLY_DELIVERED: 'warning',
  RETURN_PROCESSING: 'warning',
  RETURNED: 'destructive',
  DAMAGED: 'destructive',
  EXCHANGE_PROCESSING: 'warning',
  PARTIALLY_EXCHANGED: 'warning',
  EXCHANGED: 'success',
  MIXED: 'warning',
  CANCELLED: 'destructive',

  // Courier statuses
  NOT_BOOKED: 'muted',
  BOOKED: 'info',
  IN_TRANSIT: 'info',
  PARTIAL_DELIVERED: 'warning',
  UNKNOWN: 'warning',

  // Settlement
  NOT_APPLICABLE: 'muted',
  UNSETTLED: 'muted',
  IN_PAYMENT: 'info',
  SETTLED: 'success',

  // Purchases
  PARTIALLY_RECEIVED: 'warning',
  RECEIVED: 'success',

  // Transfers
  DRAFT: 'muted',
  RECEIVED_TRANSFER: 'success',

  // Records
  ACTIVE: 'success',
  INACTIVE: 'muted',
  ARCHIVED: 'muted',

  // Payments
  PAID: 'success',
  UNPAID: 'warning',
  PARTIAL: 'warning',

  // Inspection
  NOT_REQUIRED: 'muted',
  PARTIALLY_INSPECTED: 'warning',
  INSPECTED: 'success',

  // Courier sync
  OK: 'muted',
  REQUIRED: 'destructive',
  RESOLVED: 'success',
};

export function statusTone(status: string | null | undefined): StatusTone {
  if (!status) return 'muted';
  return TONE_BY_STATUS[status] ?? 'secondary';
}

export function statusLabel(status: string | null | undefined): string {
  if (!status) return '—';
  return status
    .split('_')
    .map((part) => (part.length <= 3 ? part : part[0] + part.slice(1).toLowerCase()))
    .join(' ');
}

export function StatusBadge({
  status,
  label,
  tone,
  className,
}: {
  status: string | null | undefined;
  label?: string ;
  tone?: StatusTone;
  className?: string;
}) {
  return (
    <Badge variant={tone ?? statusTone(status)} className={cn('rounded-full px-2.5 py-1 font-semibold leading-none tracking-[-0.01em]', className)}>
      {label ?? statusLabel(status)}
    </Badge>
  );
}
