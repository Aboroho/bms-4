'use client';

import { AlertCircle } from 'lucide-react';

/**
 * The "what went wrong" summary that sits at the top of a long form.
 *
 * Field-level messages stay under their inputs; this gives the user one place
 * to see everything and jump straight to each problem.
 */
export function FormErrorSummary({
  count,
  message,
  onFieldClick,
  fields,
}: {
  count: number;
  message?: string;
  fields?: { name: string; label: string }[];
  onFieldClick?: (name: string) => void;
}) {
  if (count === 0) return null;
  return (
    <div role="alert" className="rounded-lg border border-destructive/35 bg-destructive/5 px-3 py-2.5 text-sm">
      <p className="flex items-center gap-2 font-medium text-destructive">
        <AlertCircle className="size-4 shrink-0" />
        {message ?? (count === 1 ? 'Please fix 1 field before saving.' : `Please fix ${count} fields before saving.`)}
      </p>
      {fields && fields.length > 0 ? (
        <ul className="mt-1.5 flex flex-wrap gap-x-3 gap-y-1 pl-6">
          {fields.map((field) => (
            <li key={field.name}>
              <button
                type="button"
                onClick={() => onFieldClick?.(field.name)}
                className="text-xs text-destructive/90 underline-offset-2 hover:underline focus-visible:rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-destructive/40"
              >
                {field.label}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
