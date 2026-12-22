'use client';

import * as React from 'react';
import type { FieldValues, Path, UseFormReturn } from 'react-hook-form';
import { can } from '@/lib/auth/authorize';

/**
 * Focus utilities for forms.
 *
 * A form that says "Name is required" while the user is looking at the Save
 * button at the bottom of a long page is a form that makes them hunt. These
 * helpers put the cursor in the offending field and scroll it into view, which
 * is the behaviour the browser gives you natively but React Hook Form bypasses.
 */

/** Pick the first key from an errors object, honouring the field order given. */
export function firstErrorKey(errors: Record<string, unknown>, order?: string[]): string | null {
  const keys = Object.keys(errors);
  if (keys.length === 0) return null;
  if (!order) return keys[0];
  return order.find((field) => keys.includes(field)) ?? keys[0];
}

function focusById(id: string) {
  const el = document.getElementById(id);
  if (!el) return false;
  // Radix triggers render as buttons — still focusable, just not `HTMLElement.focus`-typed.
  (el as HTMLElement).focus({ preventScroll: true });
  el.scrollIntoView({ behavior: 'smooth', block: 'center' });
  return true;
}

/**
 * Focus the control for a react-hook-form field, falling back to the first
 * focusable node inside the field container. Radix selects and comboboxes keep
 * their id on a hidden input, so we also search the container.
 */
export function focusField(fieldName: string) {
  const direct = focusById(fieldName);
  if (direct) return true;

  const container =
    document.querySelector<HTMLElement>(`[data-field="${CSS.escape(fieldName)}"]`) ??
    document.getElementById(`${fieldName}-error`)?.parentElement ??
    null;
  if (!container) return false;

  const target = container.querySelector<HTMLElement>(
    'input:not([type=hidden]), textarea, select, button[role=combobox], [role=combobox], button',
  );
  if (!target) return false;
  target.focus({ preventScroll: true });
  target.scrollIntoView({ behavior: 'smooth', block: 'center' });
  return true;
}

/**
 * Server actions in this app return `{ ok:false, fieldErrors }`. Map those onto
 * the form so each message lands under its own input, then focus the first one.
 */
export function applyServerFieldErrors<T extends FieldValues>(
  form: UseFormReturn<T>,
  fieldErrors: Record<string, string[] | string> | undefined,
  fieldOrder?: string[],
) {
  if (!fieldErrors) return false;
  const entries = Object.entries(fieldErrors).filter(([, value]) => (Array.isArray(value) ? value.length > 0 : Boolean(value)));
  if (entries.length === 0) return false;

  for (const [field, value] of entries) {
    const message = Array.isArray(value) ? value[0] : value;
    form.setError(field as Path<T>, { type: 'server', message }, { shouldFocus: false });
  }

  const ordered = fieldOrder ?? Object.keys(fieldErrors);
  const first = ordered.find((field) => entries.some(([key]) => key === field)) ?? entries[0][0];
  // Let React paint the error text before we scroll to it.
  window.setTimeout(() => focusField(first), 60);
  return true;
}

/**
 * A submit handler wrapper: when validation fails, focus the first field React
 * Hook Form complained about, and mark the form as attempted so the summary at
 * the top can appear.
 */
export function focusOnInvalid<T extends FieldValues>(form: UseFormReturn<T>, onInvalid?: (errors: Record<string, unknown>) => void) {
  return (errors: Record<string, unknown>) => {
    onInvalid?.(errors);
    const first = firstErrorKey(errors);
    if (first) window.setTimeout(() => focusField(first), 60);
  };
}

/** Stable ids so `FormField` and the control agree without threading props. */
export function useFieldIds(prefix: string) {
  return React.useMemo(() => ({ id: prefix, errorId: `${prefix}-error` }), [prefix]);
}
