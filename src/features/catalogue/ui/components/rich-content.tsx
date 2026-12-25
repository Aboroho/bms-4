'use client';

import * as React from 'react';
import { sanitizeRichHtml } from '@/lib/rich-text/sanitize';
import { cn } from '@/lib/utils';

/**
 * Renders stored rich product content.
 *
 * The HTML that reaches this component was already produced on the server by
 * `domain/rich-content.ts` and passed through the shared allowlist sanitizer
 * before being persisted. It is sanitized here a second time, deliberately:
 * this is the one place in the catalogue that uses `dangerouslySetInnerHTML`,
 * so it must be impossible for unsanitized user-provided HTML to reach the DOM
 * even if a row was written by some other path. Plain-text fallbacks are
 * rendered as text, never as markup.
 */
export function RichContent({
  html,
  text,
  className,
  fallback = null,
}: {
  /** Already-sanitized stored HTML. Re-sanitized here before rendering. */
  html?: string | null;
  /** Plain-text fallback, rendered as text. */
  text?: string | null;
  className?: string;
  fallback?: React.ReactNode;
}) {
  const safeHtml = React.useMemo(() => (html ? sanitizeRichHtml(html, { allowImages: true }) : ''), [html]);

  if (safeHtml.trim()) {
    return (
      <div
        className={cn(
          'prose-sm max-w-none space-y-2 text-sm [&_a]:text-primary [&_a]:underline [&_blockquote]:border-l-2 [&_blockquote]:pl-3 [&_h1]:text-lg [&_h1]:font-semibold [&_h2]:text-base [&_h2]:font-semibold [&_h3]:text-sm [&_h3]:font-semibold [&_img]:h-auto [&_img]:max-w-full [&_img]:rounded-lg [&_ol]:list-decimal [&_ol]:pl-5 [&_ul]:list-disc [&_ul]:pl-5',
          className,
        )}
        dangerouslySetInnerHTML={{ __html: safeHtml }}
      />
    );
  }
  if (text && text.trim()) {
    return <p className={cn('whitespace-pre-line text-sm', className)}>{text}</p>;
  }
  return fallback ? <>{fallback}</> : null;
}
