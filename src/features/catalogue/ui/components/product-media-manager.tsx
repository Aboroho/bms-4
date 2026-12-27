'use client';
import { PreviewableImage } from '@/components/shared/image-preview';

import * as React from 'react';
import { toast } from 'sonner';
import { ArrowLeft, ArrowRight, ImagePlus, Link2, Loader2, Plus, RefreshCw, Star, Trash2, UploadCloud } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { isValidImageUrl } from '@/components/shared/image-picker';
import { DEFAULT_MAX_UPLOAD_BYTES, formatUploadLimit, uploadSizeErrorMessage } from '@/lib/storage/upload-limit';
import { MAX_IMAGES_PER_PRODUCT } from '@/features/catalogue/domain/constants';
import { cn } from '@/lib/utils';

/**
 * Product media manager: one explicit primary image plus an ordered gallery.
 *
 * Rules (enforced by domain/media.ts on the server, mirrored here):
 * - The primary image is visually distinct, has a clear empty state, and is
 *   NEVER auto-picked from the gallery.
 * - The primary is always part of the gallery. Setting a gallery image as
 *   primary just marks it. Removing the primary asks nothing silently: it is
 *   removed from the product entirely (primary cleared, gallery entry gone);
 *   promoting another image is an explicit "Set as primary" action.
 * - Gallery order is the submitted order; reordering works with dedicated
 *   move buttons so it is keyboard- and touch-accessible, plus HTML5 drag and
 *   drop where available.
 * - Uploads show per-file progress, surface errors inline with a Retry
 *   action, and both click-to-browse and drag-and-drop are supported. The
 *   total image limit is the SAME constant the server schema validates.
 */

export type GalleryImage = { url: string; alt?: string | null };

type UploadItem = {
  key: string;
  file: File;
  progress: number;
  status: 'uploading' | 'error';
  error?: string;
};

const ALLOWED_UPLOAD_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/avif'];

function uploadWithProgress(
  file: File,
  onProgress: (percent: number) => void,
): Promise<{ ok: true; url: string } | { ok: false; error: string }> {
  return new Promise((resolve) => {
    const xhr = new XMLHttpRequest();
    const body = new FormData();
    body.append('file', file);
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) onProgress(Math.round((event.loaded / event.total) * 100));
    };
    xhr.onload = () => {
      let payload: { url?: string; error?: string } = {};
      try {
        payload = JSON.parse(xhr.responseText) as { url?: string; error?: string };
      } catch {
        /* fall through */
      }
      if (xhr.status >= 200 && xhr.status < 300 && payload.url) resolve({ ok: true, url: payload.url });
      else resolve({ ok: false, error: payload.error ?? 'Upload failed.' });
    };
    xhr.onerror = () => resolve({ ok: false, error: 'Network error — check the connection and retry.' });
    xhr.open('POST', '/api/uploads');
    xhr.send(body);
  });
}

export function ProductMediaManager({
  primaryImage,
  images,
  onChange,
  onAddUrl,
}: {
  /** The explicit primary image URL (null = none selected). */
  primaryImage: string | null;
  /** Ordered gallery. The primary, when set, is one of these entries. */
  images: GalleryImage[];
  onChange: (next: { primaryImage: string | null; images: GalleryImage[] }) => void;
  /**
   * A pasted image URL joins the gallery — the same capability the original
   * image picker had. Falls back to an internal append when not provided.
   */
  onAddUrl?: (url: string) => void;
}) {
  const [uploads, setUploads] = React.useState<UploadItem[]>([]);
  const [urlDraft, setUrlDraft] = React.useState('');
  const [dragOver, setDragOver] = React.useState(false);
  const [dragIndex, setDragIndex] = React.useState<number | null>(null);
  const fileInputRef = React.useRef<HTMLInputElement>(null);

  const remainingSlots = MAX_IMAGES_PER_PRODUCT - images.length - uploads.filter((item) => item.status === 'uploading').length;

  const startUpload = React.useCallback(
    async (item: UploadItem) => {
      setUploads((current) => current.map((entry) => (entry.key === item.key ? { ...entry, status: 'uploading', progress: 0, error: undefined } : entry)));
      const result = await uploadWithProgress(item.file, (percent) =>
        setUploads((current) => current.map((entry) => (entry.key === item.key ? { ...entry, progress: percent } : entry))),
      );
      if (result.ok) {
        setUploads((current) => current.filter((entry) => entry.key !== item.key));
        onChangeRef.current.appendImage(result.url);
      } else {
        setUploads((current) => current.map((entry) => (entry.key === item.key ? { ...entry, status: 'error', error: result.error } : entry)));
      }
    },
    [],
  );

  const onChangeRef = React.useRef({
    appendImage: (url: string) => {
      if (images.some((image) => image.url === url)) return;
      onChange({ primaryImage, images: [...images, { url }] });
    },
  });
  onChangeRef.current = {
    appendImage: (url: string) => {
      if (images.some((image) => image.url === url)) {
        toast.error('That image is already in the gallery.');
        return;
      }
      if (images.length >= MAX_IMAGES_PER_PRODUCT) {
        toast.error(`A product may have at most ${MAX_IMAGES_PER_PRODUCT} images.`);
        return;
      }
      onChange({ primaryImage, images: [...images, { url }] });
    },
  };

  const addFiles = (files: File[]) => {
    const accepted: UploadItem[] = [];
    for (const file of files) {
      if (accepted.length >= remainingSlots) {
        toast.error(`A product may have at most ${MAX_IMAGES_PER_PRODUCT} images.`);
        break;
      }
      if (!ALLOWED_UPLOAD_TYPES.includes(file.type)) {
        toast.error(`${file.name}: images must be JPEG, PNG, WEBP, GIF or AVIF.`);
        continue;
      }
      if (file.size > DEFAULT_MAX_UPLOAD_BYTES) {
        toast.error(`${file.name}: ${uploadSizeErrorMessage(DEFAULT_MAX_UPLOAD_BYTES)}`);
        continue;
      }
      accepted.push({ key: `${file.name}-${file.size}-${Date.now()}-${Math.random().toString(36).slice(2)}`, file, progress: 0, status: 'uploading' });
    }
    if (accepted.length === 0) return;
    setUploads((current) => [...current, ...accepted]);
    for (const item of accepted) void startUpload(item);
  };

  const addUrl = () => {
    const url = urlDraft.trim();
    if (!isValidImageUrl(url)) {
      toast.error('Enter a valid image URL (https://… or an uploaded /api/uploads path).');
      return;
    }
    if (onAddUrl) onAddUrl(url);
    else onChangeRef.current.appendImage(url);
    setUrlDraft('');
  };

  const setPrimary = (url: string) => {
    // The primary must be part of the gallery; the image is already there.
    onChange({ primaryImage: url, images });
  };

  const removeImage = (url: string) => {
    const nextImages = images.filter((image) => image.url !== url);
    if (url === primaryImage) {
      // Explicit rule: removing the primary clears it. Nothing is promoted in
      // its place — the user picks a new primary deliberately, or the product
      // simply has none.
      onChange({ primaryImage: null, images: nextImages });
      toast.info('Primary image removed. Select a new primary from the gallery, or leave the product without one.');
    } else {
      onChange({ primaryImage, images: nextImages });
    }
  };

  const moveImage = (index: number, direction: -1 | 1) => {
    const target = index + direction;
    if (target < 0 || target >= images.length) return;
    const next = [...images];
    const [moved] = next.splice(index, 1);
    next.splice(target, 0, moved);
    onChange({ primaryImage, images: next });
  };

  const dropAt = (targetIndex: number) => {
    if (dragIndex === null || dragIndex === targetIndex) return;
    const next = [...images];
    const [moved] = next.splice(dragIndex, 1);
    next.splice(targetIndex, 0, moved);
    setDragIndex(null);
    onChange({ primaryImage, images: next });
  };

  const setAlt = (url: string, alt: string) => {
    onChange({ primaryImage, images: images.map((image) => (image.url === url ? { ...image, alt } : image)) });
  };

  return (
    <div className="space-y-4">
      {/* Primary image — visually distinct, with a clear empty state. */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start">
        <div className="shrink-0">
          <p className="mb-1.5 text-sm font-medium">
            Primary image <span className="font-normal text-muted-foreground">— the face of this product</span>
          </p>
          {primaryImage ? (
            <div className="relative size-32 overflow-hidden rounded-xl border-2 border-primary bg-muted">
              <PreviewableImage
                src={primaryImage}
                alt={images.find((image) => image.url === primaryImage)?.alt ?? 'Primary product image'}
                className="size-full rounded-none border-0"
              />
              <span className="absolute left-1.5 top-1.5 inline-flex items-center gap-1 rounded-full bg-primary px-2 py-0.5 text-xs font-medium text-primary-foreground">
                <Star className="size-3" /> Primary
              </span>
            </div>
          ) : (
            <div className="flex size-32 flex-col items-center justify-center gap-1.5 rounded-xl border-2 border-dashed bg-muted/30 p-2 text-center">
              <Star className="size-5 text-muted-foreground" aria-hidden />
              <p className="text-xs text-muted-foreground">No primary image selected</p>
            </div>
          )}
        </div>
        <p className="max-w-md text-xs text-muted-foreground sm:pt-6">
          The primary image is shown in listings, search and as the fallback photo for variants. Choose it explicitly with “Set as primary” below —
          it is never picked automatically. Removing it leaves the product without a primary until you choose one.
        </p>
      </div>

      {/* Gallery — multi-upload, drag & drop, sortable. */}
      <div className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-sm font-medium">
            Gallery <span className="font-normal text-muted-foreground">({images.length}/{MAX_IMAGES_PER_PRODUCT})</span>
          </p>
          <Button type="button" variant="outline" size="sm" disabled={remainingSlots <= 0} onClick={() => fileInputRef.current?.click()}>
            <ImagePlus className="size-4" /> Upload images
          </Button>
        </div>

        <div
          onDragOver={(event) => {
            if (event.dataTransfer.types.includes('Files')) {
              event.preventDefault();
              setDragOver(true);
            }
          }}
          onDragLeave={() => setDragOver(false)}
          onDrop={(event) => {
            event.preventDefault();
            setDragOver(false);
            addFiles(Array.from(event.dataTransfer.files ?? []));
          }}
          className={cn('rounded-xl border-2 border-dashed p-3 transition-colors', dragOver ? 'border-primary bg-primary/5' : 'border-border')}
        >
          {images.length === 0 && uploads.length === 0 ? (
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="flex w-full flex-col items-center gap-1.5 py-6 text-muted-foreground"
            >
              <UploadCloud className="size-6" aria-hidden />
              <span className="text-sm font-medium">Drag images here or click to browse</span>
              <span className="text-xs">JPEG, PNG, WEBP, GIF or AVIF · up to {formatUploadLimit(DEFAULT_MAX_UPLOAD_BYTES)} each</span>
            </button>
          ) : (
            <ul className="grid grid-cols-2 gap-2 sm:grid-cols-3 md:grid-cols-4">
              {images.map((image, index) => {
                const isPrimary = image.url === primaryImage;
                return (
                  <li
                    key={image.url}
                    draggable
                    onDragStart={() => setDragIndex(index)}
                    onDragOver={(event) => {
                      event.preventDefault();
                    }}
                    onDrop={(event) => {
                      event.preventDefault();
                      event.stopPropagation();
                      dropAt(index);
                    }}
                    className={cn('space-y-1.5 rounded-lg border bg-card p-1.5', isPrimary && 'border-primary ring-1 ring-primary')}
                  >
                    <div className="relative aspect-square overflow-hidden rounded-md bg-muted">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={image.url} alt={image.alt ?? ''} className="size-full object-cover" />
                      {isPrimary ? (
                        <span className="absolute left-1 top-1 rounded-full bg-primary px-1.5 py-0.5 text-[10px] font-medium text-primary-foreground">Primary</span>
                      ) : null}
                    </div>
                    <Input
                      value={image.alt ?? ''}
                      onChange={(event) => setAlt(image.url, event.target.value)}
                      placeholder="Alt text"
                      aria-label={`Alt text for image ${index + 1}`}
                      maxLength={200}
                      className="h-7 text-xs"
                    />
                    <div className="flex items-center justify-between gap-0.5">
                      <div className="flex items-center">
                        <Button type="button" variant="ghost" size="icon-sm" aria-label={`Move image ${index + 1} earlier`} disabled={index === 0} onClick={() => moveImage(index, -1)}>
                          <ArrowLeft className="size-3.5" />
                        </Button>
                        <Button type="button" variant="ghost" size="icon-sm" aria-label={`Move image ${index + 1} later`} disabled={index === images.length - 1} onClick={() => moveImage(index, 1)}>
                          <ArrowRight className="size-3.5" />
                        </Button>
                      </div>
                      <div className="flex items-center">
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-sm"
                          aria-label={isPrimary ? `Image ${index + 1} is the primary image` : `Set image ${index + 1} as primary`}
                          aria-pressed={isPrimary}
                          disabled={isPrimary}
                          onClick={() => setPrimary(image.url)}
                        >
                          <Star className={cn('size-3.5', isPrimary ? 'fill-current text-primary' : '')} />
                        </Button>
                        <Button type="button" variant="ghost" size="icon-sm" aria-label={`Remove image ${index + 1}`} onClick={() => removeImage(image.url)}>
                          <Trash2 className="size-3.5" />
                        </Button>
                      </div>
                    </div>
                  </li>
                );
              })}
              {uploads.map((item) => (
                <li key={item.key} className="space-y-1.5 rounded-lg border bg-card p-1.5">
                  <div className="flex aspect-square flex-col items-center justify-center gap-1.5 rounded-md bg-muted p-2 text-center">
                    {item.status === 'uploading' ? (
                      <>
                        <Loader2 className="size-4 animate-spin text-muted-foreground" aria-hidden />
                        <div className="h-1.5 w-full overflow-hidden rounded-full bg-background">
                          <div className="h-full rounded-full bg-primary transition-all" style={{ width: `${item.progress}%` }} />
                        </div>
                        <span className="text-[10px] tabular-nums text-muted-foreground">{item.progress}%</span>
                      </>
                    ) : (
                      <>
                        <p className="text-[10px] text-destructive">{item.error}</p>
                        <div className="flex gap-1">
                          <Button type="button" variant="outline" size="icon-sm" aria-label={`Retry uploading ${item.file.name}`} onClick={() => void startUpload(item)}>
                            <RefreshCw className="size-3.5" />
                          </Button>
                          <Button type="button" variant="ghost" size="icon-sm" aria-label={`Discard failed upload ${item.file.name}`} onClick={() => setUploads((current) => current.filter((entry) => entry.key !== item.key))}>
                            <Trash2 className="size-3.5" />
                          </Button>
                        </div>
                      </>
                    )}
                  </div>
                  <p className="truncate text-[10px] text-muted-foreground">{item.file.name}</p>
                </li>
              ))}
            </ul>
          )}
        </div>
        <div className="flex gap-2">
          <Input
            value={urlDraft}
            onChange={(event) => setUrlDraft(event.target.value)}
            placeholder="…or paste an image URL"
            aria-label="Image URL"
            className="font-mono text-xs"
            onKeyDown={(event) => {
              if (event.key !== 'Enter') return;
              event.preventDefault();
              addUrl();
            }}
          />
          <Button type="button" variant="outline" size="sm" disabled={!urlDraft.trim() || remainingSlots <= 0} onClick={addUrl}>
            <Plus className="size-3.5" /> <Link2 className="size-3.5" /> Add URL
          </Button>
        </div>
        <p className="text-xs text-muted-foreground">
          Drag tiles to reorder, or use the arrow buttons — order here is the order in the storefront gallery. Click the star to choose the primary.
        </p>
      </div>

      <input
        ref={fileInputRef}
        type="file"
        accept={ALLOWED_UPLOAD_TYPES.join(',')}
        multiple
        className="hidden"
        aria-hidden
        onChange={(event) => {
          const files = Array.from(event.target.files ?? []);
          event.target.value = '';
          addFiles(files);
        }}
      />
    </div>
  );
}
