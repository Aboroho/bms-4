'use client';

import * as React from 'react';
import { toast } from 'sonner';
import { ImagePlus, Link2, Loader2, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { cn } from '@/lib/utils';

/**
 * One image, chosen either by uploading a file or by pasting a URL.
 *
 * Both routes end up as the same thing — a string in `value` — because that is
 * all the database stores. Product images, per-image slots, attribute images and
 * variant images all use this so the two methods behave identically wherever an
 * image can be set, rather than each screen growing its own upload-only control.
 *
 * Uploads go through /api/uploads, which validates permission, size and the file
 * signature; a URL is validated as an absolute http(s) address before it is
 * accepted, since anything else would render as a broken image forever.
 */

export function isValidImageUrl(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return false;
  // A relative path is fine: it points at an upload served from this origin.
  if (trimmed.startsWith('/')) return true;
  try {
    const url = new URL(trimmed);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

async function uploadFile(file: File): Promise<string | null> {
  const body = new FormData();
  body.append('file', file);
  const response = await fetch('/api/uploads', { method: 'POST', body });
  const payload = (await response.json().catch(() => ({}))) as { url?: string; error?: string };
  if (!response.ok || !payload.url) {
    toast.error(payload.error ?? 'Upload failed.');
    return null;
  }
  return payload.url;
}

/** Uploads several files, stopping at `limit` total images. */
export async function uploadImages(
  files: FileList | null,
  options: { current: number; limit: number },
): Promise<string[]> {
  if (!files || files.length === 0) return [];
  const urls: string[] = [];
  for (const file of Array.from(files)) {
    if (options.current + urls.length >= options.limit) {
      toast.error(`You can attach up to ${options.limit} images.`);
      break;
    }
    const url = await uploadFile(file);
    if (url) urls.push(url);
  }
  return urls;
}

export function ImagePicker({
  value,
  onChange,
  label,
  uploadLabel = 'Upload',
  urlLabel = 'Paste URL',
  hint,
  size = 'md',
  className,
  disabled,
}: {
  value: string | null | undefined;
  onChange: (url: string | null) => void;
  /** Accessible name, e.g. "Product image" or "Image for Red / Large". */
  label: string;
  uploadLabel?: string;
  urlLabel?: string;
  hint?: string;
  size?: 'sm' | 'md';
  className?: string;
  disabled?: boolean;
}) {
  const [uploading, setUploading] = React.useState(false);
  const [urlOpen, setUrlOpen] = React.useState(false);
  const [urlDraft, setUrlDraft] = React.useState('');

  const pick = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setUploading(true);
    const url = await uploadFile(files[0]!);
    setUploading(false);
    if (url) onChange(url);
  };

  const applyUrl = () => {
    if (!isValidImageUrl(urlDraft)) {
      toast.error('Enter a full image URL starting with http:// or https://');
      return;
    }
    onChange(urlDraft.trim());
    setUrlDraft('');
    setUrlOpen(false);
  };

  const box = size === 'sm' ? 'size-9' : 'size-20';

  return (
    <div className={cn('flex items-start gap-2', className)}>
      {value ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={value} alt="" className={cn('shrink-0 rounded border object-cover', box)} />
      ) : null}

      <div className="flex flex-wrap items-center gap-1">
        <label
          className={cn(
            'flex cursor-pointer items-center justify-center gap-1 rounded border border-dashed text-muted-foreground hover:bg-accent',
            size === 'sm' ? 'size-9' : 'h-9 px-3 text-xs',
            disabled || uploading ? 'pointer-events-none opacity-60' : '',
          )}
          title={`Upload ${label.toLowerCase()}`}
        >
          {uploading ? <Loader2 className="size-3.5 animate-spin" /> : <ImagePlus className="size-3.5" />}
          {size === 'md' ? <span>{uploadLabel}</span> : null}
          <span className="sr-only">
            {uploadLabel} for {label}
          </span>
          <input
            type="file"
            accept="image/*"
            className="sr-only"
            onChange={(event) => {
              void pick(event.target.files);
              // Allow choosing the same file again after removing it.
              event.target.value = '';
            }}
            disabled={disabled || uploading}
          />
        </label>

        <Popover
          open={urlOpen}
          onOpenChange={(next) => {
            setUrlOpen(next);
            if (!next) setUrlDraft('');
          }}
        >
          <PopoverTrigger asChild>
            <Button
              type="button"
              variant="outline"
              size={size === 'sm' ? 'icon-sm' : 'sm'}
              className={size === 'sm' ? 'size-9' : 'h-9 text-xs'}
              disabled={disabled}
              aria-label={`${urlLabel} for ${label}`}
              title={urlLabel}
            >
              <Link2 className="size-3.5" />
              {size === 'md' ? <span>{urlLabel}</span> : null}
            </Button>
          </PopoverTrigger>
          <PopoverContent align="start" className="w-80 space-y-2 p-3">
            <p className="text-xs font-medium text-muted-foreground">{urlLabel}</p>
            <Input
              value={urlDraft}
              onChange={(event) => setUrlDraft(event.target.value)}
              placeholder="https://example.com/photo.jpg"
              inputMode="url"
              aria-label={`Image URL for ${label}`}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  applyUrl();
                }
              }}
            />
            {urlDraft.trim() && !isValidImageUrl(urlDraft) ? (
              <p className="text-[11px] text-destructive">That does not look like an image URL.</p>
            ) : null}
            {urlDraft.trim() && isValidImageUrl(urlDraft) ? (
              // Show it before committing: a URL that 404s is otherwise only
              // discovered after saving the product.
              // eslint-disable-next-line @next/next/no-img-element
              <img src={urlDraft.trim()} alt="" className="h-24 w-full rounded border object-contain" />
            ) : null}
            <div className="flex justify-end gap-1.5">
              <Button type="button" variant="ghost" size="sm" onClick={() => setUrlOpen(false)}>
                Cancel
              </Button>
              <Button type="button" size="sm" onClick={applyUrl} disabled={!isValidImageUrl(urlDraft)}>
                Use image
              </Button>
            </div>
          </PopoverContent>
        </Popover>

        {value ? (
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            className="size-9"
            onClick={() => onChange(null)}
            aria-label={`Remove ${label.toLowerCase()}`}
            disabled={disabled}
          >
            <Trash2 className="size-3.5" />
          </Button>
        ) : null}
      </div>

      {hint ? <p className="w-full text-[11px] text-muted-foreground">{hint}</p> : null}
    </div>
  );
}
