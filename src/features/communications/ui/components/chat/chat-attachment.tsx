'use client';

import * as React from 'react';
import { Download, FileText, FileWarning, Paperclip, X } from 'lucide-react';
import type { ChatMessageView } from '../../../shared';

export type ChatAttachmentView = ChatMessageView['attachments'][number];

/** Human-readable byte size (KB/MB) for attachment cards/labels. */
export function formatAttachmentSize(bytes: number | null | undefined): string | null {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes) || bytes < 0) return null;
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb >= 100 ? Math.round(kb) : kb.toFixed(1)} KB`;
  return `${(kb / 1024).toFixed(1)} MB`;
}

function kindOf(attachment: ChatAttachmentView): 'image' | 'video' | 'audio' | 'document' {
  const mime = attachment.mimeType ?? '';
  const type = (attachment.type || '').toLowerCase();
  if (mime.startsWith('image/') || type === 'image' || type === 'sticker') return 'image';
  if (mime.startsWith('video/') || type === 'video') return 'video';
  if (mime.startsWith('audio/') || type === 'audio') return 'audio';
  return 'document';
}

/**
 * One received/sent attachment rendered inside its bubble.
 *
 * Images render inline (lazy, natural aspect — never stretched) and open a
 * lightbox on tap; video/audio use native controls (metadata-only preload,
 * so opening a chat never downloads every binary); PDFs and other files
 * get a compact card with open/download actions. Anything whose bytes are
 * not available yet (or fail to load) degrades to a clear “unavailable”
 * state — never a broken-image icon. `url` is always the protected media
 * endpoint, so tokens/paths/temporary Meta URLs never reach the browser.
 */
export function ChatAttachment({ attachment }: { attachment: ChatAttachmentView }) {
  const [failed, setFailed] = React.useState(false);
  const [lightbox, setLightbox] = React.useState(false);
  const kind = kindOf(attachment);
  const { url } = attachment;
  const size = formatAttachmentSize(attachment.sizeBytes);
  const label = attachment.filename ?? (attachment.type ? `${attachment.type} attachment` : 'Attachment');

  if (!url || failed) {
    return (
      <div className="flex max-w-[240px] items-center gap-2 rounded-lg bg-background/60 px-2.5 py-2 text-xs" data-chat-attachment-unavailable={attachment.id}>
        <FileWarning className="size-4 shrink-0 text-muted-foreground" aria-hidden />
        <span className="min-w-0">
          <span className="block truncate font-medium">{label}</span>
          <span className="block text-[11px] text-muted-foreground">
            Attachment unavailable{size ? ` · ${size}` : ''}
          </span>
        </span>
      </div>
    );
  }

  if (kind === 'image') {
    return (
      <>
        <button
          type="button"
          onClick={() => setLightbox(true)}
          className="block max-w-[260px] overflow-hidden rounded-lg focus-visible:outline-2"
          aria-label={`View ${label}`}
          data-chat-attachment={attachment.id}
        >
          {/* eslint-disable-next-line @next/next/no-img-element -- protected internal media endpoint; next/image cannot proxy it */}
          <img
            src={url}
            alt={label}
            loading="lazy"
            onError={() => setFailed(true)}
            className="max-h-64 w-auto max-w-full object-contain"
          />
        </button>
        {lightbox ? (
          <ImageLightbox src={url} alt={label} onClose={() => setLightbox(false)} />
        ) : null}
      </>
    );
  }

  if (kind === 'video') {
    return (
      <video
        src={url}
        controls
        preload="metadata"
        playsInline
        onError={() => setFailed(true)}
        className="max-h-72 w-auto max-w-[260px] rounded-lg"
        data-chat-attachment={attachment.id}
      />
    );
  }

  if (kind === 'audio') {
    return (
      <div className="max-w-[260px]" data-chat-attachment={attachment.id}>
        <p className="mb-1 flex items-center gap-1.5 truncate text-xs font-medium">
          <Paperclip className="size-3 shrink-0" aria-hidden /> {label}
        </p>
        <audio src={url} controls preload="metadata" onError={() => setFailed(true)} className="w-full max-w-[260px]" />
      </div>
    );
  }

  const isPdf = attachment.mimeType === 'application/pdf';
  return (
    <div className="flex max-w-[260px] items-center gap-2 rounded-lg bg-background/60 px-2.5 py-2" data-chat-attachment={attachment.id}>
      <FileText className="size-6 shrink-0 text-muted-foreground" aria-hidden />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-xs font-medium">{label}</span>
        <span className="block truncate text-[11px] text-muted-foreground">
          {[attachment.mimeType, size].filter(Boolean).join(' · ') || 'File'}
        </span>
      </span>
      <span className="flex shrink-0 items-center gap-1">
        {isPdf ? (
          <a href={url} target="_blank" rel="noopener noreferrer" className="rounded px-1.5 py-1 text-[11px] font-medium text-primary hover:bg-muted">
            Open
          </a>
        ) : null}
        <a
          href={`${url}${url.includes('?') ? '&' : '?'}download=1`}
          className="inline-flex items-center gap-0.5 rounded px-1.5 py-1 text-[11px] font-medium text-primary hover:bg-muted"
          aria-label={`Download ${label}`}
        >
          <Download className="size-3.5" aria-hidden /> Save
        </a>
      </span>
    </div>
  );
}

function ImageLightbox({ src, alt, onClose }: { src: string; alt: string; onClose: () => void }) {
  React.useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div
      className="fixed inset-0 z-[60] flex flex-col bg-black/90"
      role="dialog"
      aria-modal="true"
      aria-label={alt}
      data-chat-lightbox
      onClick={onClose}
    >
      <div className="flex items-center justify-between px-3 py-2">
        <p className="min-w-0 truncate text-sm text-white/90">{alt}</p>
        <span className="flex shrink-0 items-center gap-1">
          <a
            href={`${src}${src.includes('?') ? '&' : '?'}download=1`}
            onClick={(event) => event.stopPropagation()}
            className="inline-flex min-h-10 items-center gap-1 rounded-md px-2 text-sm text-white hover:bg-white/10"
          >
            <Download className="size-4" aria-hidden /> Save
          </a>
          <button
            type="button"
            onClick={onClose}
            className="inline-flex size-10 items-center justify-center rounded-md text-white hover:bg-white/10"
            aria-label="Close image viewer"
          >
            <X className="size-5" aria-hidden />
          </button>
        </span>
      </div>
      {/* eslint-disable-next-line @next/next/no-img-element -- protected internal media endpoint */}
      <img src={src} alt={alt} className="min-h-0 flex-1 object-contain px-2 pb-4" />
    </div>
  );
}
