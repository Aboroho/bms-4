'use client';

import * as React from 'react';
import { CalendarDays } from 'lucide-react';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';

/**
 * A native `<input type="date">` with a calendar icon that is actually visible.
 *
 * Chromium draws its own picker indicator, but Safari and Firefox draw none at
 * all, and where it does appear it sits flush against the border with the value
 * text running straight into it. This renders one clear icon INSIDE the field,
 * on the left, with the padding to match, so the field reads as a date at a
 * glance on every browser.
 *
 * The native picker is untouched and still reachable: the real indicator stays
 * in the DOM, is moved over our icon and made transparent, so clicking the icon
 * opens the browser's own calendar, and the keyboard and screen-reader
 * behaviour of a plain date input is exactly what it was.
 */
export const DATE_INPUT_CLASS = 'date-input pl-9';

function DateInput({ className, ...props }: Omit<React.ComponentProps<'input'>, 'type'>) {
  return (
    <div className="relative">
      <CalendarDays
        className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
        aria-hidden
      />
      <Input type="date" className={cn(DATE_INPUT_CLASS, className)} {...props} />
    </div>
  );
}

export { DateInput };
