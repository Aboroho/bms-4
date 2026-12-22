'use client';

import * as React from 'react';
import { can } from '@/lib/auth/authorize';

export type FieldErrorMap = Record<string, string | undefined>;

/**
 * Field errors for the hand-rolled forms that do not use React Hook Form.
 *
 * Server actions already return `{ fieldErrors }`. This turns that into state
 * the form can render under each input, plus a `focusFirst()` that puts the
 * cursor on the first offending control — the same behaviour the RHF forms get
 * from `applyServerFieldErrors`.
 */
export function useFieldErrors<TField extends string = string>(ids?: Partial<Record<TField, string>>) {
  const [errors, setErrors] = React.useState<FieldErrorMap>({});

  const clear = React.useCallback((field?: TField) => {
    setErrors((current) => {
      if (!field) return {};
      if (!(field in current)) return current;
      const next = { ...current };
      delete next[field];
      return next;
    });
  }, []);

  const clearAll = React.useCallback(() => setErrors({}), []);

  const focusFirst = React.useCallback(
    (map?: FieldErrorMap) => {
      const source = map ?? errors;
      const first = Object.keys(source)[0];
      if (!first) return;
      const id = ids?.[first as TField] ?? first;
      window.setTimeout(() => {
        const el =
          document.getElementById(id) ??
          document.querySelector<HTMLElement>(`[data-field="${CSS.escape(first)}"] input, [data-field="${CSS.escape(first)}"] button`);
        el?.focus({ preventScroll: true });
        el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }, 60);
    },
    [errors, ids],
  );

  /** Set from a server `fieldErrors` payload; returns true when fields were found. */
  const setFromServer = React.useCallback(
    (fieldErrors: Record<string, string[] | string> | undefined | null) => {
      if (!fieldErrors) return false;
      const mapped: FieldErrorMap = {};
      for (const [field, messages] of Object.entries(fieldErrors)) {
        mapped[field] = Array.isArray(messages) ? messages[0] : messages;
      }
      if (Object.keys(mapped).length === 0) return false;
      setErrors(mapped);
      focusFirst(mapped);
      return true;
    },
    [focusFirst],
  );

  return { errors, setErrors, clear, clearAll, focusFirst, setFromServer, hasErrors: Object.keys(errors).length > 0, count: Object.keys(errors).length };
}
