'use client';

import * as React from 'react';
import { Printer, Truck } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ResponsiveDialog } from '@/components/shared/responsive-dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';

export function InvoicePrintButton({
  orderId,
  courierLabelUnavailableReason,
}: {
  orderId: string;
  courierLabelUnavailableReason: string | null;
}) {
  const openPrint = (format: 'thermal' | 'normal') => {
    const url = `/print/orders/${orderId}/invoice?format=${format}&autoprint=1&returnTo=${encodeURIComponent(`/orders/${orderId}`)}`;
    window.open(url, '_blank', 'noopener,noreferrer');
  };
  const openCourierLabel = () => {
    const url = `/print/orders/${orderId}/courier-label?autoprint=1`;
    window.open(url, '_blank', 'noopener,noreferrer');
  };

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button type="button" size="sm" variant="outline">
          <Printer className="size-4" /> Print invoice
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-80">
        <DropdownMenuLabel>Choose format</DropdownMenuLabel>
        <DropdownMenuItem onSelect={() => openPrint('thermal')}>Thermal invoice</DropdownMenuItem>
        <DropdownMenuItem onSelect={() => openPrint('normal')}>Normal invoice</DropdownMenuItem>
        {courierLabelUnavailableReason ? (
          <DropdownMenuItem disabled className="h-auto cursor-not-allowed items-start whitespace-normal py-2" title={courierLabelUnavailableReason}>
            <Truck className="mt-0.5 size-4" />
            <span className="min-w-0 whitespace-normal">
              <span className="block font-medium">Courier label — unavailable</span>
              <span className="mt-0.5 block text-xs leading-snug text-muted-foreground">{courierLabelUnavailableReason}</span>
            </span>
          </DropdownMenuItem>
        ) : (
          <DropdownMenuItem onSelect={openCourierLabel}>
            <Truck className="size-4" /> Courier label
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * The same print choices as a controlled dialog, opened from the order action
 * bar's overflow menu so the dialog lives in the persistent bar rather than in
 * a dropdown that unmounts when it closes.
 */
export function InvoicePrintDialog({
  orderId,
  courierLabelUnavailableReason,
  open,
  onOpenChange,
}: {
  orderId: string;
  courierLabelUnavailableReason: string | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const openPrint = (format: 'thermal' | 'normal') => {
    const url = `/print/orders/${orderId}/invoice?format=${format}&autoprint=1&returnTo=${encodeURIComponent(`/orders/${orderId}`)}`;
    window.open(url, '_blank', 'noopener,noreferrer');
    onOpenChange(false);
  };
  const openCourierLabel = () => {
    const url = `/print/orders/${orderId}/courier-label?autoprint=1`;
    window.open(url, '_blank', 'noopener,noreferrer');
    onOpenChange(false);
  };

  return (
    <ResponsiveDialog mobileDefaultHeight={0.5}
      open={open}
      onOpenChange={onOpenChange}
      title="Print invoice"
      description="Choose what to print for this order."
      maxWidth="sm:max-w-sm"
      footer={
        <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Close</Button>
      }
    >
      <div className="space-y-2 py-2">
        <Button type="button" variant="outline" className="w-full justify-start" onClick={() => openPrint('thermal')}>
          <Printer className="size-4" /> Thermal invoice
        </Button>
        <Button type="button" variant="outline" className="w-full justify-start" onClick={() => openPrint('normal')}>
          <Printer className="size-4" /> Normal invoice
        </Button>
        {courierLabelUnavailableReason ? (
          <div className="flex items-start gap-2 rounded-md border px-3 py-2" title={courierLabelUnavailableReason}>
            <Truck className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
            <span className="min-w-0 text-xs leading-snug text-muted-foreground">
              <span className="block font-medium text-foreground">Courier label — unavailable</span>
              <span className="mt-0.5 block">{courierLabelUnavailableReason}</span>
            </span>
          </div>
        ) : (
          <Button type="button" variant="outline" className="w-full justify-start" onClick={openCourierLabel}>
            <Truck className="size-4" /> Courier label
          </Button>
        )}
      </div>
    </ResponsiveDialog>
  );
}
