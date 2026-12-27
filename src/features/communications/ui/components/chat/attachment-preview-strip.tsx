'use client';

import * as React from 'react';
import { FileText, Loader2, Music, Video, X } from 'lucide-react';
import type { AttachmentKind } from '../../../domain/attachment-policy';
import { formatAttachmentSize } from './chat-attachment';

export type PendingAttachmentPreview = {
  /** Staging handle once uploaded; null while the upload is in flight. */
  uploadId: string | null;
  localKey: string;
  filename: string;
  mimeType: string;
  kind: AttachmentKind;
  sizeBytes: number;
  /** Object URL for image thumbnails (composer-owned until send). */
  previewUrl: string | null;
  uploading: boolean;
};

/**
 * The strip of staged files above the composer input: image thumbnails for
 * photos, icon + name + size for everything else, a remove control per
 * file, and an uploading affordance while the server staging call runs.
 * Files here join the NEXT send as one message (text + attachments).
 */
export function AttachmentPreviewStrip({
  items,
  onRemove,
}: {
  items: PendingAttachmentPreview[];
  onRemove: (localKey: string) => void;
}) {
  if (items.length === 0) return null;
  return (
    <div className="mb-2 flex flex-wrap gap-2" data-chat-attachment-preview-strip>
      {items.map((item) => (
        <div
          key={item.localKey}
          className="relative flex max-w-[180px] items-center gap-2 rounded-lg border bg-muted/40 py-1.5 pl-1.5 pr-1"
          data-chat-attachment-preview={item.localKey}
        >
          {item.previewUrl ? (
            // eslint-disable-next-line @next/next/no-img-element -- local object URL thumbnail
            <img src={item.previewUrl} alt="" className="size-9 shrink-0 rounded-md object-cover" />
          ) : (
            <span className="flex size-9 shrink-0 items-center justify-center rounded-md bg-background text-muted-foreground">
              {item.kind === 'video' ? <Video className="size-4" aria-hidden /> : item.kind === 'audio' ? <Music className="size-4" aria-hidden /> : <FileText className="size-4" aria-hidden />}
            </span>
          )}
          <span className="min-w-0 flex-1">
            <span className="block truncate text-xs font-medium">{item.filename}</span>
            <span className="block truncate text-[10px] text-muted-foreground">
              {item.uploading ? 'Uploading…' : (formatAttachmentSize(item.sizeBytes) ?? item.mimeType)}
            </span>
          </span>
          {item.uploading ? (
            <Loader2 className="mr-1 size-4 shrink-0 animate-spin text-muted-foreground" aria-hidden />
          ) : (
            <button
              type="button"
              onClick={() => onRemove(item.localKey)}
              className="inline-flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
              aria-label={`Remove ${item.filename}`}
              data-chat-attachment-remove={item.localKey}
            >
              <X className="size-3.5" aria-hidden />
            </button>
          )}
        </div>
      ))}
    </div>
  );
}
