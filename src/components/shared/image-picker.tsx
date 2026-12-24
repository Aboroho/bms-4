'use client';

import * as React from 'react';
import { toast } from 'sonner';
import { ImagePlus, Loader2 } from 'lucide-react';
import { ResponsiveDialog } from '@/components/shared/responsive-dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';
import { can } from '@/lib/auth/authorize';
import { DEFAULT_MAX_UPLOAD_BYTES, formatUploadLimit, uploadSizeErrorMessage } from '@/lib/storage/upload-limit';

/**
 * One image control, one icon, one responsive picker.
 *
 * Uploads and pasted URLs both become the same string value, so product,
 * attribute and variant images all share the same preview and validation rules.
 * The responsive dialog is centred on desktop and a full-screen bottom drawer
 * on phones, keeping long picker interactions usable beside the mobile keyboard.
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
  // Client-side pre-check against the shared 5 MB default so an oversized
  // file is rejected instantly with a clear message instead of a round trip.
  // The server remains the authority (it may allow a configured override).
  if (file.size > DEFAULT_MAX_UPLOAD_BYTES) {
    toast.error(uploadSizeErrorMessage(DEFAULT_MAX_UPLOAD_BYTES));
    return null;
  }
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
  uploadLabel = 'Upload image',
  urlLabel = 'Paste image URL',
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
  const [open, setOpen] = React.useState(false);
  const [uploading, setUploading] = React.useState(false);
  const [urlDraft, setUrlDraft] = React.useState(value ?? '');
  const inputId = React.useId();

  const setOpenAndDraft = (next: boolean) => {
    if (next) setUrlDraft(value ?? '');
    setOpen(next);
  };

  const pick = async (files: FileList | null) => {
    const file = files?.[0];
    if (!file) return;
    setUploading(true);
    try {
      const url = await uploadFile(file);
      if (url) setUrlDraft(url);
    } catch {
      toast.error('Upload failed. Please try again.');
    } finally {
      setUploading(false);
    }
  };

  const applyUrl = () => {
    const url = urlDraft.trim();
    if (!isValidImageUrl(url)) {
      toast.error('Enter an image URL starting with http://, https://, or /');
      return;
    }
    onChange(url);
    setOpen(false);
  };

  const removeImage = () => {
    onChange(null);
    setUrlDraft('');
    setOpen(false);
  };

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
        aria-label={`${value ? 'Change' : 'Choose'} ${label.toLowerCase()} image`}
        title={`${value ? 'Change' : 'Choose'} ${label.toLowerCase()} image`}
        onClick={() => setOpenAndDraft(true)}
        disabled={disabled}
      >
        <ImagePlus className="size-4" />
      </Button>
      {hint ? <p className="text-xs text-muted-foreground">{hint}</p> : null}

      <ResponsiveDialog mobileDefaultHeight={0.72}
        open={open}
        onOpenChange={setOpenAndDraft}
        title={`Choose ${label.toLowerCase()} image`}
        description={`Upload a file or paste a URL. Preview the image before applying it. JPEG, PNG, WEBP, GIF or AVIF up to ${formatUploadLimit(DEFAULT_MAX_UPLOAD_BYTES)}.`}
        maxWidth="max-w-xl"
        contentClassName="space-y-4"
        footer={
          <>
            {value ? (
              <Button type="button" variant="destructive" size="sm" onClick={removeImage} className="mr-auto">
                Remove image
              </Button>
            ) : null}
            <Button type="button" variant="ghost" size="sm" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button type="button" size="sm" onClick={applyUrl} disabled={!isValidImageUrl(urlDraft) || uploading}>
              Use image
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <label
            htmlFor={inputId}
            className={cn(
              'flex cursor-pointer items-center justify-center gap-2 rounded-lg border border-dashed p-4 text-sm font-medium transition-colors hover:bg-accent',
              uploading && 'pointer-events-none opacity-60',
            )}
          >
            {uploading ? <Loader2 className="size-4 animate-spin" /> : <ImagePlus className="size-4" />}
            {uploading ? 'Uploading…' : uploadLabel}
            <input
              id={inputId}
              type="file"
              accept="image/*"
              className="sr-only"
              disabled={disabled || uploading}
              onChange={(event) => {
                void pick(event.currentTarget.files);
                // Permit selecting the same file again after cancelling.
                event.currentTarget.value = '';
              }}
            />
          </label>

          <div className="space-y-2">
            <label htmlFor={`${inputId}-url`} className="text-sm font-medium">{urlLabel}</label>
            <Input
              id={`${inputId}-url`}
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
              <p className="text-xs text-destructive">Enter a valid http(s) URL or an app-relative image path.</p>
            ) : null}
          </div>

          {urlDraft.trim() && isValidImageUrl(urlDraft) ? (
            <div className="rounded-lg border bg-muted/20 p-2">
              <p className="mb-2 text-xs font-medium text-muted-foreground">Preview</p>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={urlDraft.trim()} alt={`Preview ${label.toLowerCase()}`} className="mx-auto max-h-64 max-w-full rounded object-contain" />
            </div>
          ) : null}
          {hint ? <p className="text-xs text-muted-foreground">{hint}</p> : null}
        </div>
      </ResponsiveDialog>
    </div>
  );
}
