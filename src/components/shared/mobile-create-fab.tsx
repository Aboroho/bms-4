'use client';

import * as React from 'react';
import Link from 'next/link';
import { Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { cn } from '@/lib/utils';

const FAB_CLASS =
  'fixed right-4 bottom-[calc(5.25rem+env(safe-area-inset-bottom))] z-40 size-14 min-h-14 min-w-14 rounded-full p-0 shadow-lg shadow-primary/25 md:hidden';

/** Plus trigger for mobile create dialogs; dialogs own the actual action. */
export function MobileCreateFabButton({
  label,
  onClick,
  disabled,
  className,
}: {
  label: string;
  onClick?: React.MouseEventHandler<HTMLButtonElement>;
  disabled?: boolean;
  className?: string;
}) {
  return (
    <Button
      type="button"
      size="icon"
      aria-label={label}
      title={label}
      onClick={onClick}
      disabled={disabled}
      className={cn(FAB_CLASS, className)}
    >
      <Plus className="size-6" aria-hidden="true" />
    </Button>
  );
}

/** Fixed, safe-area-aware mobile create action for links or a small action menu. */
export function MobileCreateFab({
  label,
  items,
}: {
  label: string;
  items: Array<{ href: string; label: string }>;
}) {
  if (items.length === 0) return null;
  if (items.length === 1) {
    const item = items[0];
    return (
      <Button asChild size="icon" aria-label={item.label} title={item.label} className={FAB_CLASS}>
        <Link href={item.href}>
          <Plus className="size-6" aria-hidden="true" />
        </Link>
      </Button>
    );
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button type="button" size="icon" aria-label={label} title={label} className={FAB_CLASS}>
          <Plus className="size-6" aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" align="end" className="min-w-52">
        {items.map((item) => (
          <DropdownMenuItem key={item.href} asChild>
            <Link href={item.href}>{item.label}</Link>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
