'use client';

import * as React from 'react';
import { Label } from '@/components/ui/label';
import { cn } from '@/lib/utils';

/**
 * Label + control + hint + inline error. Every field is programmatically
 * labelled (either by `htmlFor` or by wrapping) for screen readers.
 *
 * `data-field` is the hook the form focus helper uses to find the control when
 * the visible input has no id of its own (Radix selects, comboboxes, pickers).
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
  return (
    <div className={cn('space-y-1.5', className)} data-field={id} data-invalid={errorText ? 'true' : undefined}>
      <Label htmlFor={id} className="flex items-center gap-1">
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
      {description ? <p className="text-xs text-muted-foreground">{description}</p> : null}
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
