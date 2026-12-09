'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { MoreHorizontal } from 'lucide-react';
import type { OrderLineStatus } from '@prisma/client';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Textarea } from '@/components/ui/textarea';
import { setLineStatusAction } from '@/features/orders/actions';
import { canTransitionLine } from '@/features/orders/status';

/**
 * Per-line status actions (spec 7.5).
 *
 * Lines move independently once goods are physically out — one pair delivered,
 * another returned — so each row carries its own action menu. Every change
 * needs a reason, and the service re-derives the order status from the lines
 * afterwards (BP-47, BP-48) rather than letting the UI guess.
 */
const LINE_TARGETS: Array<{ status: OrderLineStatus; label: string }> = [
  { status: 'DELIVERED', label: 'Mark delivered' },
  { status: 'RETURN_PROCESSING', label: 'Move to return processing' },
  { status: 'RETURNED', label: 'Mark returned' },
  { status: 'DAMAGED', label: 'Mark damaged' },
  { status: 'EXCHANGE_PROCESSING', label: 'Move to exchange processing' },
  { status: 'CANCELLED', label: 'Cancel this line' },
];

export function OrderLineActions({
  orderId,
  lineId,
  status,
  productTitle,
}: {
  orderId: string;
  lineId: string;
  status: OrderLineStatus;
  productTitle: string;
}) {
  const router = useRouter();
  const [target, setTarget] = React.useState<OrderLineStatus | null>(null);
  const [reason, setReason] = React.useState('');
  const [saving, setSaving] = React.useState(false);

  // The same transition table the service enforces, so the menu never offers a
  // move that would be rejected.
  const available = LINE_TARGETS.filter((entry) => canTransitionLine(status, entry.status));

  const apply = async () => {
    if (!target) return;
    setSaving(true);
    const response = await setLineStatusAction({ orderId, lineId, status: target, reason: reason.trim() });
    setSaving(false);
    if (!response.ok) {
      toast.error(response.error);
      return;
    }
    toast.success('Line updated');
    setTarget(null);
    setReason('');
    router.refresh();
  };

  if (available.length === 0) {
    return <span className="text-xs text-muted-foreground">—</span>;
  }

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="icon" className="size-7" aria-label={`Actions for ${productTitle}`}>
            <MoreHorizontal className="size-4" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-56">
          <DropdownMenuLabel className="text-xs">Line actions</DropdownMenuLabel>
          <DropdownMenuSeparator />
          {available.map((entry) => (
            <DropdownMenuItem key={entry.status} onSelect={() => setTarget(entry.status)}>
              {entry.label}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>

      <Dialog open={target !== null} onOpenChange={(open) => (!open ? setTarget(null) : undefined)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{LINE_TARGETS.find((entry) => entry.status === target)?.label}</DialogTitle>
            <DialogDescription>
              {productTitle} — the order status is re-derived from all of its lines once this is saved.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-1.5">
            <label htmlFor="line-reason" className="text-xs font-medium">
              Reason <span className="text-destructive">*</span>
            </label>
            <Textarea
              id="line-reason"
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              rows={3}
              maxLength={500}
              placeholder="Why is this line moving? e.g. customer rejected one pair at the door"
            />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setTarget(null)}>
              Cancel
            </Button>
            <Button onClick={apply} disabled={saving || reason.trim().length < 5}>
              {saving ? 'Saving…' : 'Save'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
