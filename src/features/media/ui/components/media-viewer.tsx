'use client';

import * as React from 'react';
import { ChevronLeft, ChevronRight, Download, FileWarning, X } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { ResponsiveDialog } from '@/components/shared/responsive-dialog';
import type { MediaAssetDto } from '../../application/context';

/**
 * In-place file viewer: native browser rendering where supported (images,
 * PDF, video, audio, safe text), a neutral fallback with download otherwise.
 * The file streams from its canonical media URL — never loaded whole into
 * application memory — and HTML/SVG are never rendered inline (SVG is
 * served sandboxed; anything else textual is shown as escaped text).
 */
export function MediaViewer({
  asset,
  onClose,
  onPrev,
  onNext,
  positionLabel,
}: {
  asset: MediaAssetDto | null;
  onClose: () => void;
  /** Step to the previous/next file in the current listing, when offered. */
  onPrev?: () => void;
  onNext?: () => void;
  /** e.g. "3 of 12" — the stepping position within the current listing. */
  positionLabel?: string;
}) {
  const [text, setText] = React.useState<string | null>(null);
  const [textError, setTextError] = React.useState(false);

  React.useEffect(() => {
    setText(null);
    setTextError(false);
    if (!asset) return;
    if (!isTextPreview(asset)) return;
    let cancelled = false;
    fetch(asset.url)
      .then((r) => (r.ok ? r.text() : Promise.reject(new Error('failed'))))
      .then((body) => {
        if (!cancelled) setText(body.slice(0, 200_000));
      })
      .catch(() => {
        if (!cancelled) setTextError(true);
      });
    return () => {
      cancelled = true;
    };
  }, [asset]);

  if (!asset) return null;
  const isImage = asset.mimeType.startsWith('image/');
  const isVideo = asset.mimeType.startsWith('video/');
  const isAudio = asset.mimeType.startsWith('audio/');
  const isPdf = asset.mimeType === 'application/pdf';

  return (
    <ResponsiveDialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={asset.filename}
      description={asset.altText ? `Alt text: ${asset.altText}` : `${asset.mimeType} · ${formatSize(asset.sizeBytes)}`}
      maxWidth="max-w-3xl"
      mobileDefaultHeight={0.8}
      footer={
        <>
          <Button type="button" variant="ghost" size="sm" onClick={onClose}>
            <X className="size-4" /> Close
          </Button>
          {onPrev || onNext ? (
            <span className="ml-2 flex items-center gap-1">
              <Button type="button" variant="outline" size="icon-sm" onClick={onPrev} disabled={!onPrev} aria-label="Previous file">
                <ChevronLeft className="size-4" />
              </Button>
              {positionLabel ? <span className="min-w-14 text-center text-xs text-muted-foreground">{positionLabel}</span> : null}
              <Button type="button" variant="outline" size="icon-sm" onClick={onNext} disabled={!onNext} aria-label="Next file">
                <ChevronRight className="size-4" />
              </Button>
            </span>
          ) : null}
          <a href={asset.url} download={asset.filename} className="ml-auto">
            <Button type="button" size="sm" variant="outline">
              <Download className="size-4" /> Download
            </Button>
          </a>
        </>
      }
    >
      <div className="space-y-3">
        {isImage ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={asset.url} alt={asset.altText ?? asset.filename} className="mx-auto max-h-[70dvh] w-auto max-w-full rounded-lg object-contain" />
        ) : isVideo ? (
          <video src={asset.url} controls className="mx-auto max-h-[70dvh] w-full rounded-lg bg-black" preload="metadata" />
        ) : isAudio ? (
          <audio src={asset.url} controls className="w-full" preload="metadata" />
        ) : isPdf ? (
          <iframe title={`PDF preview of ${asset.filename}`} src={asset.url} className="h-[70dvh] w-full rounded-lg border" />
        ) : isTextPreview(asset) ? (
          textError ? (
            <PreviewFallback asset={asset} />
          ) : (
            <pre className="max-h-[70dvh] overflow-auto rounded-lg border bg-muted/30 p-3 text-xs whitespace-pre-wrap">{text ?? 'Loading preview…'}</pre>
          )
        ) : (
          <PreviewFallback asset={asset} />
        )}
      </div>
    </ResponsiveDialog>
  );
}

function isTextPreview(asset: MediaAssetDto): boolean {
  return ['text/plain', 'text/markdown', 'text/csv'].some((t) => asset.mimeType.startsWith(t));
}

function PreviewFallback({ asset }: { asset: MediaAssetDto }) {
  return (
    <div className="flex flex-col items-center gap-2 rounded-lg border border-dashed p-8 text-center">
      <FileWarning className="size-8 text-muted-foreground" />
      <p className="max-w-sm text-sm text-muted-foreground">
        No inline preview is available for this file type ({asset.mimeType}). Download it to view the contents.
      </p>
      <a href={asset.url} download={asset.filename}>
        <Button type="button" size="sm">
          <Download className="size-4" /> Download {asset.filename}
        </Button>
      </a>
    </div>
  );
}

export function formatSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}
