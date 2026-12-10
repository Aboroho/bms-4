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
const LINE_TARGETS: Array<{ status: OrderLineStatus; label: string; description: string }> = [
  { status: 'DELIVERED', label: 'Mark delivered', description: 'The goods reached the customer.' },
  { status: 'RETURN_PROCESSING', label: 'Start return processing', description: 'The goods are on their way back to the store.' },
  { status: 'RETURNED', label: 'Mark returned', description: 'The goods are back and have been accepted.' },
  { status: 'DAMAGED', label: 'Mark damaged', description: 'The goods came back unusable and go to damaged stock.' },
  { status: 'EXCHANGE_PROCESSING', label: 'Start exchange processing', description: 'A replacement is being arranged for this line.' },
  /*
   * There is deliberately no "cancel this line". Removing an item is a change to
   * what was sold, which belongs in Edit items — that path re-prices the order and
   * releases the reservation properly. A line-level cancel only relabelled the row
   * and left the order's money and stock disagreeing with its lines.
   */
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
            <DropdownMenuItem key={entry.status} onSelect={() => setTarget(entry.status)} className="flex-col items-start gap-0.5">
              <span>{entry.label}</span>
              <span className="text-[11px] text-muted-foreground">{entry.description}</span>
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>

      <Dialog open={target !== null} onOpenChange={(open) => (!open ? setTarget(null) : undefined)}>
        {/* @mobile-ok short dialog: a handful of controls, readable at phone width */}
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
