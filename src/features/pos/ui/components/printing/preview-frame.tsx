'use client';

import * as React from 'react';
import { mmToPx } from '@/features/pos/domain/print-documents';

/**
 * Physical-page preview.
 *
 * The document renders at its real millimetre size and is only *scaled* for
 * screen display, so what the user sees is the geometry the printer receives.
 * A caption states the physical size and the current zoom.
 */
export function PreviewFrame({
  children,
  widthMm,
  heightMm,
  caption,
  testId = 'print-preview-frame',
}: {
  children: React.ReactNode;
  widthMm: number;
  heightMm?: number | null;
  caption?: React.ReactNode;
  testId?: string;
}) {
  const containerRef = React.useRef<HTMLDivElement>(null);
  const [available, setAvailable] = React.useState(0);

  React.useEffect(() => {
    const element = containerRef.current;
    if (!element) return;
    const measure = () => setAvailable(element.clientWidth);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const targetPx = mmToPx(widthMm);
  const usable = available > 0 ? available - 2 : 720;
  const scale = Math.max(0.2, Math.min(1, usable / Math.max(1, targetPx)));

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
        <span data-testid="preview-size-caption">
          {caption ?? `${Number(widthMm.toFixed(1))} mm${heightMm ? ` × ${Number(heightMm.toFixed(1))} mm` : ' wide'}`}
        </span>
        <span data-testid="preview-scale">Preview {Math.round(scale * 100)}%</span>
      </div>
      <div ref={containerRef} className="max-h-[70vh] overflow-auto rounded-lg border bg-muted/30 p-3" data-testid={testId}>
        <div style={{ zoom: scale } as React.CSSProperties} className="w-fit">
          {children}
        </div>
      </div>
    </div>
  );
}
