'use client';

import * as React from 'react';
import { ImagePlus, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { MediaPickerDialog } from '@/features/media/ui/components/media-picker-dialog';
import { uploadImagesToMedia } from '@/features/media/ui/components/media-upload';
import { cn } from '@/lib/utils';

/**
 * One image control backed by the central media library.
 *
 * Clicking opens the media picker (browse/search/select existing files,
 * upload new ones, or import an external URL into the library). The value
 * is always a canonical managed-media URL or a legacy `/api/uploads/…` URL
 * saved before the library existed — both keep resolving. There is no
 * direct-upload or paste-a-URL bypass anymore: external images enter the
 * library through the picker's import action.
 */

export function isValidImageUrl(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('/api/uploads/') || trimmed.startsWith('/media/')) return true;
  if (trimmed.startsWith('/')) return true;
  try {
    const url = new URL(trimmed);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

/** Uploads several files into the media library, stopping at `limit` total. */
export async function uploadImages(
  files: FileList | null,
  options: { current: number; limit: number },
): Promise<string[]> {
  if (!files || files.length === 0) return [];
  const all = Array.from(files);
  const room = Math.max(0, options.limit - options.current);
  const picked = all.slice(0, room);
  // uploadImagesToMedia accepts a FileList-shaped input internally via Array.from.
  const urls = await uploadImagesToMedia(picked);
  return urls;
}

export function ImagePicker({
  value,
  onChange,
  label,
  hint,
  size = 'md',
  className,
  disabled,
}: {
  value: string | null | undefined;
  onChange: (url: string | null) => void;
  /** Accessible name, e.g. "Product image" or "Image for Red / Large". */
  label: string;
  /** @deprecated Kept for API compatibility; the picker dialog labels itself. */
  uploadLabel?: string;
  /** @deprecated Kept for API compatibility; imports happen inside the picker. */
  urlLabel?: string;
  hint?: string;
  size?: 'sm' | 'md';
  className?: string;
  disabled?: boolean;
}) {
  const [open, setOpen] = React.useState(false);
  const previewSize = size === 'sm' ? 'size-9' : 'size-10';

  return (
    <div className={cn('flex items-center gap-2', className)}>
      {value ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={value} alt={`Selected ${label.toLowerCase()}`} className={cn('shrink-0 rounded border object-cover', previewSize)} />
      ) : null}
      <Button
        type="button"
        variant="outline"
        size="icon-sm"
        className={cn(previewSize, 'border-dashed')}
        aria-label={`${value ? 'Change' : 'Choose'} ${label.toLowerCase()} from media library`}
        title={`${value ? 'Change' : 'Choose'} ${label.toLowerCase()} from media library`}
        onClick={() => setOpen(true)}
        disabled={disabled}
      >
        <ImagePlus className="size-4" />
      </Button>
      {value && !disabled ? (
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          className={previewSize}
          aria-label={`Remove ${label.toLowerCase()} image`}
          title={`Remove ${label.toLowerCase()} image`}
          onClick={() => onChange(null)}
        >
          <X className="size-4" />
        </Button>
      ) : null}
      {hint ? <p className="text-xs text-muted-foreground">{hint}</p> : null}
      <MediaPickerDialog
        open={open}
        onOpenChange={setOpen}
        multiple={false}
        kind="images"
        title={`Choose ${label.toLowerCase()} image`}
        onSelect={(urls) => onChange(urls[0] ?? null)}
      />
    </div>
  );
}
