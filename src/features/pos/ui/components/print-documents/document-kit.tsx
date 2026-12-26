import * as React from 'react';
import { formatMoney } from '@/lib/money';
import { PRINT_BREAK_CSS, printPageCss } from '@/features/pos/domain/print-documents';
import type { PrintDocumentId } from '@/features/pos/schemas/printing-settings.schema';
import { can } from '@/lib/auth/authorize';

/**
 * Shared building blocks for every printable document.
 *
 * The same components render in the customization preview, the single-order
 * print route and the print document (iframe), so a saved setting can never be
 * honoured in one place and ignored in another.
 */

export function PrintMoney({ value }: { value: string | number }) {
  return <>{formatMoney(value)}</>;
}

export function printDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  });
}

export function channelLabel(channel: string): string {
  if (channel === 'IN_STORE') return 'In-store sale';
  if (channel === 'FACEBOOK') return 'Facebook';
  if (channel === 'WEBSITE') return 'Website';
  return 'Other';
}

/**
 * Wraps a document with its `@page` rule and print-only CSS.
 *
 * `@page` is emitted here and nowhere else. The app shell's global stylesheet
 * keeps its own rule for browser-printed reports, but a print document always
 * carries its physical size with it.
 */
export function PrintDocumentRoot({
  document,
  settings,
  pageCss,
  extraCss,
  className,
  style,
  pageRule = true,
  children,
}: {
  document: PrintDocumentId;
  settings: unknown;
  pageCss?: string;
  extraCss?: string;
  className?: string;
  style?: React.CSSProperties;
  /**
   * `false` for in-app previews: a preview must never inject its `@page` rule
   * into the application document, where it would fight the global report
   * print rule and resize unrelated printouts. Print documents keep the rule.
   */
  pageRule?: boolean;
  children: React.ReactNode;
}) {
  /*
   * A thermal page has no fixed length and Chromium ignores `size: … auto`,
   * so the receipt's `@page` rule is *measured* by the print job (or by the
   * print route) and never embedded here — an embedded `auto` rule would only
   * compete with the measured one.
   */
  const effectivePageCss = !pageRule
    ? ''
    : (pageCss ?? (document === 'thermal-invoice' ? '' : printPageCss(document, settings)));
  const css = `${effectivePageCss}\n${PRINT_BREAK_CSS}\n${extraCss ?? ''}`;
  return (
    <div className={className} data-print-document={document} style={style}>
      <style>{css}</style>
      {children}
    </div>
  );
}

/**
 * One physical page. `print-page` participates in the shared break rules: a
 * page never splits internally and every page except the first starts a new
 * sheet, so the last label cannot produce a trailing blank page.
 */
export function PrintPage({
  widthMm,
  heightMm,
  padding,
  background,
  color,
  border,
  shadow = true,
  className,
  style,
  children,
  ...rest
}: {
  widthMm?: number;
  heightMm?: number;
  padding?: string;
  background?: string;
  color?: string;
  border?: string;
  shadow?: boolean;
  className?: string;
  style?: React.CSSProperties;
  children?: React.ReactNode;
} & React.HTMLAttributes<HTMLElement>) {
  return (
    <article
      className={['print-page', className].filter(Boolean).join(' ')}
      style={{
        position: 'relative',
        width: widthMm ? `${widthMm}mm` : undefined,
        minHeight: heightMm ? `${heightMm}mm` : undefined,
        padding,
        background,
        color,
        border,
        overflow: 'hidden',
        boxShadow: shadow ? '0 1px 4px rgba(15, 23, 42, 0.18)' : undefined,
        ...style,
      }}
      {...rest}
    >
      {children}
    </article>
  );
}

/** Logo image with explicit physical dimensions so print and preview agree. */
export function PrintLogo({
  url,
  widthMm,
  heightMm,
  align,
  grayscale = false,
}: {
  url: string;
  widthMm: number;
  heightMm: number;
  align: 'left' | 'center' | 'right';
  /** Renders the artwork in grayscale in BOTH preview and print. */
  grayscale?: boolean;
}) {
  if (!url.trim()) return null;
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={url}
      alt=""
      data-print-field="logo"
      style={{
        display: 'block',
        width: `${widthMm}mm`,
        height: `${heightMm}mm`,
        objectFit: 'contain',
        filter: grayscale ? 'grayscale(1)' : undefined,
        marginLeft: align === 'right' ? 'auto' : undefined,
        marginRight: align === 'left' ? 'auto' : undefined,
        marginInline: align === 'center' ? 'auto' : undefined,
      }}
    />
  );
}

export function PrintDivider({
  style,
  widthMm,
  color,
}: {
  style: 'none' | 'dashed' | 'dotted' | 'solid';
  widthMm: number;
  color: string;
}) {
  if (style === 'none') return null;
  return (
    <hr
      data-print-field="divider"
      style={{
        border: 0,
        borderTop: `${widthMm}mm ${style} ${color}`,
        margin: '0',
        width: '100%',
      }}
    />
  );
}
