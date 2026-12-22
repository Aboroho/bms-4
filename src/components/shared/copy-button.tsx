'use client';

import * as React from 'react';
import { toast } from 'sonner';
import { Check, Copy } from 'lucide-react';
import { cn } from '@/lib/utils';
import { can } from '@/lib/auth/authorize';

/**
 * Copies a value to the clipboard.
 *
 * Order codes, phone numbers and tracking numbers are all read aloud and typed
 * into other systems — a phone call to the courier, a search in a spreadsheet.
 * Selecting them by hand on a phone is fiddly and error-prone, and a mistyped
 * tracking number is a support call.
 *
 * `navigator.clipboard` needs a secure context and can be denied, so there is a
 * fallback that selects a temporary textarea and uses the older command. Either
 * way the user is told what happened: a silent copy is indistinguishable from a
 * broken button.
 */
export function CopyButton({
  value,
  label,
  className,
  srLabel,
  compact = false,
}: {
  /** What lands on the clipboard. */
  value: string | null | undefined;
  /** Short description of the thing, used in the toast: "Order code copied". */
  label: string;
  className?: string;
  /** Compact icon button for dense inline values such as order references. */
  compact?: boolean;
  /** Accessible name when the visible icon is the only affordance. */
  srLabel?: string;
}) {
  const [copied, setCopied] = React.useState(false);

  const copy = async (event: React.MouseEvent) => {
    // These buttons sit inside links and table rows that navigate on click.
    event.preventDefault();
    event.stopPropagation();
    const text = (value ?? '').trim();
    if (!text) {
      toast.error(`There is no ${label.toLowerCase()} to copy yet.`);
      return;
    }
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
      } else {
        const area = document.createElement('textarea');
        area.value = text;
        area.setAttribute('readonly', '');
        area.style.position = 'fixed';
        area.style.opacity = '0';
        document.body.appendChild(area);
        area.select();
        document.execCommand('copy');
        document.body.removeChild(area);
      }
      setCopied(true);
      toast.success(`${label} copied`);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      toast.error(`Could not copy the ${label.toLowerCase()}.`);
    }
  };

  if (!value) return null;

  return (
    <button
      type="button"
      onClick={copy}
      aria-label={srLabel ?? `Copy ${label.toLowerCase()}`}
      title={`Copy ${label.toLowerCase()}`}
      /*
       * The compact variant used to be a 16 px icon, which is a 16 px tap target
       * on a phone. It keeps the small icon but reserves a 32 px (and 44 px on
       * touch) box around it, pulled back with negative margins so dense rows do
       * not grow.
       */
      className={cn(
        'inline-flex size-7 shrink-0 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
        compact && '-m-1.5 size-8 p-0 pointer-coarse:size-11',
        className,
      )}
    >
      {copied ? <Check className={cn(compact ? 'size-3' : 'size-3.5', 'text-success')} /> : <Copy className={compact ? 'size-3' : 'size-3.5'} />}
    </button>
  );
}
