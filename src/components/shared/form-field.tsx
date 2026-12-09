'use client';

import * as React from 'react';
import { Label } from '@/components/ui/label';
import { cn } from '@/lib/utils';

/**
 * Label + control + hint + inline error. Every field is programmatically
 * labelled (either by `htmlFor` or by wrapping) for screen readers.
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
}: {
  id: string;
  label: React.ReactNode;
  required?: boolean;
  hint?: React.ReactNode;
  error?: string | string[];
  className?: string;
  children: React.ReactNode;
  description?: React.ReactNode;
}) {
  const errorText = Array.isArray(error) ? error[0] : error;
  return (
    <div className={cn('space-y-1.5', className)}>
      <Label htmlFor={id} className="flex items-center gap-1">
        {label}
        {required ? (
          <span className="text-destructive" aria-hidden>
            *
          </span>
        ) : null}
      </Label>
      {children}
      {description ? <p className="text-xs text-muted-foreground">{description}</p> : null}
      {errorText ? (
        <p className="text-xs font-medium text-destructive" role="alert" id={`${id}-error`}>
          {errorText}
        </p>
      ) : hint ? (
        <p className="text-xs text-muted-foreground">{hint}</p>
      ) : null}
    </div>
  );
}
