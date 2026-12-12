'use client';

import * as React from 'react';
import { Printer } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';

export function InvoicePrintButton({ orderId }: { orderId: string }) {
  const openPrint = (format: 'thermal' | 'normal') => {
    const url = `/print/orders/${orderId}/invoice?format=${format}&autoprint=1&returnTo=${encodeURIComponent(`/orders/${orderId}`)}`;
    window.open(url, '_blank', 'noopener,noreferrer');
  };

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button type="button" size="sm" variant="outline">
          <Printer className="size-4" /> Print invoice
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuLabel>Choose format</DropdownMenuLabel>
        <DropdownMenuItem onSelect={() => openPrint('thermal')}>Thermal invoice</DropdownMenuItem>
        <DropdownMenuItem onSelect={() => openPrint('normal')}>Normal invoice</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
