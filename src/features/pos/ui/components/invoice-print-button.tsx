'use client';

import * as React from 'react';
import { Printer, Truck } from 'lucide-react';
import { Button } from '@/components/ui/button';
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
