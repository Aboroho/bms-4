'use client';

import * as React from 'react';
import { Info } from 'lucide-react';
import { Label } from '@/components/ui/label';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';

/**
 * Label + control + hint + inline error. Every field is programmatically
 * labelled (either by `htmlFor` or by wrapping) for screen readers.
 *
 * `data-field` is the hook the form focus helper uses to find the control when
 * the visible input has no id of its own (Radix selects, comboboxes, pickers).
 *
 * Two kinds of supporting text, deliberately rendered differently:
 *
 * - `description` is STATIC explanation — what this field means, why it is
 *   locked, what the number is used for. Repeating that in grey type under
 *   every control turned a long form into a wall of small print, so it now
 *   lives behind a small information icon beside the label, revealed on hover,
 *   keyboard focus and tap. One shared implementation, so every form behaves
 *   identically.
 * - `hint` is DYNAMIC feedback — "Looking for this number…", "3 upazilas in
 *   Dhaka", "Pick a district first." It changes as the user works, so it stays
 *   under the control where they can see it change.
 *
 * Validation errors always stay directly under their own field.
 */
export function FormField({
  id,
  label,
  required,
  hint,
  error,
  className,
  children,
  description,
  optionalLabel,
}: {
  id: string;
  label: React.ReactNode;
  required?: boolean;
  hint?: React.ReactNode;
  error?: string | string[] | undefined;
  className?: string;
  children: React.ReactNode;
  description?: React.ReactNode;
  optionalLabel?: React.ReactNode;
}) {
  const errorText = Array.isArray(error) ? error[0] : error;
  const helpId = `${id}-help`;
  return (
    <div className={cn('space-y-1.5', className)} data-field={id} data-invalid={errorText ? 'true' : undefined}>
      {/*
        The label row height comes from the label text alone: the label uses
        `leading-4` (16px) and the help trigger is 16px, so a field with a
        tooltip occupies exactly the same height as one without — no reserved
        space, no `min-h-*` placeholder (measured in the browser tests).
      */}
      <div className="flex items-center gap-1">
        <Label htmlFor={id} className="flex items-center gap-0.5 leading-4 sm:gap-1">
          {label}
          {required ? (
            <span className="text-destructive" aria-hidden>
              *
            </span>
          ) : optionalLabel ? (
            <span className="font-normal text-muted-foreground">
              {typeof optionalLabel === 'string' && !optionalLabel.startsWith('(') ? `(${optionalLabel})` : optionalLabel}
            </span>
          ) : null}
        </Label>
        {description ? <FieldHelp id={helpId} label={label} description={description} /> : null}
      </div>
      <div
        className={cn(
          'rounded-lg transition-[box-shadow,background-color]',
          // A subtle danger tint on the control itself, so a long form shows
          // at a glance which fields need attention without reading every line.
          errorText
            ? '[&_input]:border-destructive [&_input]:bg-destructive/5 [&_textarea]:border-destructive [&_textarea]:bg-destructive/5 [&_button[role=combobox]]:border-destructive [&_button[role=combobox]]:bg-destructive/5'
            : undefined,
        )}
      >
        {children}
      </div>
      {errorText ? (
        <p className="flex items-start gap-1.5 text-xs font-medium text-destructive" role="alert" id={`${id}-error`}>
          <svg aria-hidden viewBox="0 0 16 16" className="mt-[1px] size-3.5 shrink-0 fill-current">
            <path d="M8 1.5a1 1 0 0 1 .87.5l6.2 10.7A1 1 0 0 1 14.2 14.2H1.8a1 1 0 0 1-.87-1.5L7.13 2a1 1 0 0 1 .87-.5Zm0 3.3a.85.85 0 0 0-.85.85v3.4a.85.85 0 0 0 1.7 0v-3.4A.85.85 0 0 0 8 4.8Zm0 6.2a.9.9 0 1 0 0 1.8.9.9 0 0 0 0-1.8Z" />
          </svg>
          {errorText}
        </p>
      ) : hint ? (
        <p className="text-xs text-muted-foreground">{hint}</p>
      ) : null}
    </div>
  );
}

/**
 * The small information icon beside a label.
 *
 * Radix opens a tooltip on hover and on keyboard focus, but a phone has neither
 * until you tap, so the trigger is a real button whose click toggles it. The
 * text is also rendered for assistive technology through `aria-describedby`, so
 * the explanation is reachable whether or not the tooltip is open.
 */
export function FieldHelp({
  id,
  label,
  description,
}: {
  id: string;
  label: React.ReactNode;
  description: React.ReactNode;
}) {
  const [open, setOpen] = React.useState(false);
  const triggerRef = React.useRef<HTMLButtonElement>(null);
  const plainLabel = typeof label === 'string' ? label : 'this field';

  /*
   * Dismissal beyond Radix's hover/focus handling: a tap-opened tooltip must
   * not linger detached from its label. Close on outside pointer-down and on
   * ancestor scroll (but not when the tooltip's own long text is scrolled).
   * Escape is handled by Radix via `onOpenChange`.
   */
  React.useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (triggerRef.current?.contains(target)) return;
      if (document.getElementById(id)?.contains(target)) return;
      setOpen(false);
    };
    const onScroll = (event: Event) => {
      const target = event.target as Node | null;
      if (target instanceof Element && target.closest('[data-slot="tooltip"]')) return;
      setOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('scroll', onScroll, true);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('scroll', onScroll, true);
    };
  }, [open, id]);

  return (
    <Tooltip open={open} onOpenChange={setOpen}>
      <TooltipTrigger
        ref={triggerRef}
        type="button"
        aria-label={`About ${plainLabel}`}
        aria-describedby={id}
        data-testid={`field-help-${id}`}
        onClick={(event) => {
          // A tap on a phone has no hover to reveal the tooltip, so it toggles.
          // preventDefault keeps the tap from also activating the field's label.
          event.preventDefault();
          setOpen((current) => !current);
        }}
        className="relative inline-flex size-4 shrink-0 items-center justify-center rounded-full text-muted-foreground outline-none transition-colors after:absolute after:-inset-1 after:content-[''] hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50"
      >
        <Info className="size-3.5" aria-hidden />
        <span className="sr-only">{description}</span>
      </TooltipTrigger>
      <TooltipContent
        id={id}
        side="top"
        className="max-h-[min(50vh,20rem)] w-fit max-w-[min(16rem,calc(100vw-2rem))] overflow-y-auto text-left font-normal"
      >
        {description}
      </TooltipContent>
    </Tooltip>
  );
}

/**
 * A row of form fields laid out by the width available to the ROW ITSELF
 * (a CSS container query), not by the viewport:
 *
 * - while the container can comfortably hold two fields side by side, they
 *   share a row — the desktop pairing every existing form expects;
 * - below that width each field takes a row of its own at the full
 *   available width, so nothing is squeezed, clipped or awkwardly wrapped,
 *   and controls never overflow their parent into horizontal scrolling.
 *
 * Viewport breakpoints (`sm:grid-cols-2`) get both cases wrong somewhere:
 * they squeeze fields inside narrow dialogs/drawers on a wide screen, and
 * they stack fields that genuinely fit inside a wide panel on a narrow
 * one. Container width is the quantity that actually decides fit, for
 * FormFields, raw labelled controls and grouped rows alike. A child that
 * must always own its row (a textarea, a note) uses `col-span-full`.
 *
 * `columnsAt="compact"` pairs up sooner (for short numeric pairs such as a
 * discount type + amount that stay comfortable — and intentionally paired —
 * on a phone).
 */
export function FieldRow({
  children,
  className,
  columnsAt = 'default',
}: {
  children: React.ReactNode;
  className?: string;
  columnsAt?: 'default' | 'compact';
}) {
  return (
    <div className="@container">
      <div
        data-field-row=""
        className={cn(
          /*
           * `[&>*]:min-w-0` lets a field shrink below its content's
           * min-content width (a long select value, a date input) instead
           * of forcing the column — and the page — wider than the
           * container. Pairing floor: 24rem gives two ~184px columns,
           * comfortable for selects (whose values truncate gracefully);
           * below it each field owns a full-width row.
           */
          'grid grid-cols-1 gap-3 [&>*]:min-w-0',
          columnsAt === 'compact' ? '@[19rem]:grid-cols-2' : '@[24rem]:grid-cols-2',
          className,
        )}
      >
        {children}
      </div>
    </div>
  );
}

/** Inline error text for hand-rolled forms that are not wrapped in `FormField`. */
export function FieldError({ id, message }: { id: string; message?: string | undefined }) {
  if (!message) return null;
  return (
    <p className="flex items-start gap-1.5 text-xs font-medium text-destructive" role="alert" id={`${id}-error`}>
      <svg aria-hidden viewBox="0 0 16 16" className="mt-[1px] size-3.5 shrink-0 fill-current">
        <path d="M8 1.5a1 1 0 0 1 .87.5l6.2 10.7A1 1 0 0 1 14.2 14.2H1.8a1 1 0 0 1-.87-1.5L7.13 2a1 1 0 0 1 .87-.5Zm0 3.3a.85.85 0 0 0-.85.85v3.4a.85.85 0 0 0 1.7 0v-3.4A.85.85 0 0 0 8 4.8Zm0 6.2a.9.9 0 1 0 0 1.8.9.9 0 0 0 0-1.8Z" />
      </svg>
      {message}
    </p>
  );
}
