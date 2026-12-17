'use client';

import * as React from 'react';
import { CalendarRange, X } from 'lucide-react';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';

/**
 * A single control for a date window.
 *
 * Two bare "from"/"to" boxes made the filter bar read as a form to fill in and
 * forced staff to think in two dates. This shows the window as one phrase and
 * offers the shortcuts that actually get used (today, last 7 days, this month)
 * while still submitting plain `from` / `to` GET parameters, so URLs stay
 * shareable and the page keeps working without JavaScript.
 */
const PRESETS: Array<{ label: string; days?: number; month?: boolean; yesterday?: boolean }> = [
  { label: 'Today', days: 0 },
  { label: 'Yesterday', days: 0, yesterday: true },
  { label: 'Last 7 days', days: 6 },
  { label: 'Last 30 days', days: 29 },
  { label: 'This month', month: true },
];

function toISO(date: Date): string {
  // Local calendar date, not UTC: a "today" filter must mean the user's today.
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function formatLabel(from: string, to: string): string {
  if (!from && !to) return 'Any date';
  const show = (value: string) => {
    if (!value) return '…';
    const [year, month, day] = value.split('-').map(Number);
    if (!year || !month || !day) return value;
    return new Date(year, month - 1, day).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
  };
  if (from && to) return from === to ? show(from) : `${show(from)} → ${show(to)}`;
  return from ? `From ${show(from)}` : `Until ${show(to)}`;
}

export function DateRangeFilter({
  from,
  to,
  label = 'Date range',
  className,
  formId,
}: {
  from: string;
  to: string;
  label?: string;
  className?: string;
  /** When the submitting form is elsewhere (e.g. inside a sheet/portal), associate the hidden inputs with it. */
  formId?: string;
}) {
  const [open, setOpen] = React.useState(false);
  const [start, setStart] = React.useState(from);
  const [end, setEnd] = React.useState(to);

  React.useEffect(() => {
    setStart(from);
    setEnd(to);
  }, [from, to]);

  const applyPreset = (preset: (typeof PRESETS)[number]) => {
    const today = new Date();
    if (preset.month) {
      setStart(toISO(new Date(today.getFullYear(), today.getMonth(), 1)));
      setEnd(toISO(today));
      return;
    }
    if (preset.yesterday) {
      const yesterday = new Date(today);
      yesterday.setDate(today.getDate() - 1);
      setStart(toISO(yesterday));
      setEnd(toISO(yesterday));
      return;
    }
    const begin = new Date(today);
    begin.setDate(today.getDate() - (preset.days ?? 0));
    setStart(toISO(begin));
    setEnd(toISO(today));
  };

  const active = Boolean(start || end);

  return (
    <div className={cn('flex min-w-0 items-center gap-1', className)}>
      {/* The form submits these, and the popover only edits them. */}
      <input type="hidden" name="from" value={start} form={formId} />
      <input type="hidden" name="to" value={end} form={formId} />
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button type="button" variant="outline" aria-label={`${label}: ${formatLabel(start, end)}`} className="h-8 min-h-9 min-w-0 justify-start gap-1.5 whitespace-normal px-2.5 text-xs font-normal sm:h-9 sm:min-h-0 sm:gap-2 sm:px-3 sm:text-sm">
            <CalendarRange className="size-4 text-muted-foreground" />
            <span className="min-w-0 break-words">{formatLabel(start, end)}</span>
          </Button>
        </PopoverTrigger>
        <PopoverContent align="start" className="w-[min(18rem,calc(100vw-1.5rem))] space-y-3 p-3">
          <p className="text-xs font-medium text-muted-foreground">{label}</p>
          <div className="flex flex-wrap gap-1.5">
            {PRESETS.map((preset) => (
              <Button key={preset.label} type="button" size="sm" variant="secondary" className="h-7 text-xs" onClick={() => applyPreset(preset)}>
                {preset.label}
              </Button>
            ))}
          </div>
          {/* Native date inputs need ~150px each; two of them do not fit a phone popover. */}
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <label className="space-y-1 text-xs text-muted-foreground">
              From
              <Input type="date" value={start} max={end || undefined} onChange={(event) => setStart(event.target.value)} className="h-8" />
            </label>
            <label className="space-y-1 text-xs text-muted-foreground">
              To
              <Input type="date" value={end} min={start || undefined} onChange={(event) => setEnd(event.target.value)} className="h-8" />
            </label>
          </div>
          <div className="flex items-center justify-between gap-2 border-t pt-2">
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="h-7 text-xs"
              onClick={() => {
                setStart('');
                setEnd('');
              }}
            >
              Clear
            </Button>
            <Button type="button" size="sm" className="h-7 text-xs" onClick={() => setOpen(false)}>
              Done
            </Button>
          </div>
        </PopoverContent>
      </Popover>
      {active ? (
        <Button
          type="button"
          size="icon-sm"
          variant="ghost"
          aria-label="Clear the date range"
          onClick={() => {
            setStart('');
            setEnd('');
          }}
        >
          <X className="size-3.5" />
        </Button>
      ) : null}
    </div>
  );
}
