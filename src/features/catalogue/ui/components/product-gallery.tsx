'use client';
import { ImagePreview } from '@/components/shared/image-preview';

import * as React from 'react';
import { ChevronLeft, ChevronRight, ImageOff } from 'lucide-react';
import { cn } from '@/lib/utils';

export type GalleryImage = {
  id: string;
  url: string;
  alt: string | null;
};

/**
 * The ecommerce product gallery: one large primary image with a thumbnail
 * strip beneath it.
 *
 * On a phone the gallery is the first thing on the page and the thumbnails
 * scroll horizontally inside their own strip, so the page itself never gains a
 * horizontal scrollbar and nothing is clipped. Selecting a thumbnail swaps the
 * main image; a selected variant's image is injected by the caller and shown
 * first, following the existing image-inheritance rules.
 */
export function ProductGallery({
  images,
  title,
  /** Extra images injected by the currently selected variant, shown first. */
  activeImageUrl,
}: {
  images: GalleryImage[];
  title: string;
  activeImageUrl?: string | null;
}) {
  // A variant image leads the strip and is de-duplicated against the gallery,
  // so selecting "Red" adds its photo once rather than repeating it.
  const all = React.useMemo(() => {
    const list: GalleryImage[] = [];
    if (activeImageUrl) list.push({ id: 'selected-variant', url: activeImageUrl, alt: `${title} selected variant` });
    for (const image of images) {
      if (!image.url) continue;
      if (list.some((existing) => existing.url === image.url)) continue;
      list.push(image);
    }
    return list;
  }, [images, activeImageUrl, title]);

  const [selectedId, setSelectedId] = React.useState<string | null>(null);

  // Selecting a variant moves the gallery to that variant's photo.
  React.useEffect(() => {
    if (activeImageUrl) setSelectedId('selected-variant');
  }, [activeImageUrl]);

  const current = all.find((image) => image.id === selectedId) ?? all[0] ?? null;
  const currentIndex = current ? all.findIndex((image) => image.id === current.id) : -1;

  const step = (delta: number) => {
    if (all.length < 2 || currentIndex < 0) return;
    const next = (currentIndex + delta + all.length) % all.length;
    setSelectedId(all[next]!.id);
  };

  if (!current) {
    return (
      <div className="flex aspect-square w-full items-center justify-center rounded-xl border border-dashed bg-muted/30 text-muted-foreground">
        <div className="flex flex-col items-center gap-2">
          <ImageOff className="size-8" aria-hidden />
          <p className="text-xs">No image yet</p>
        </div>
      </div>
    );
  }

  return (
    <div className="min-w-0 space-y-2">
      <div className="relative overflow-hidden rounded-xl border bg-muted/20">
        <ImagePreview
          src={current.url}
          alt={current.alt ?? title}
          className="block w-full focus-visible:ring-2 focus-visible:ring-ring"
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={current.url}
            alt={current.alt ?? title}
            className="block aspect-square w-full object-contain"
            data-testid="gallery-main-image"
          />
        </ImagePreview>
        {all.length > 1 ? (
          <>
            <button
              type="button"
              onClick={() => step(-1)}
              aria-label="Previous image"
              className="absolute left-2 top-1/2 -translate-y-1/2 rounded-full border bg-background/90 p-1.5 shadow-sm transition-colors hover:bg-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <ChevronLeft className="size-4" />
            </button>
            <button
              type="button"
              onClick={() => step(1)}
              aria-label="Next image"
              className="absolute right-2 top-1/2 -translate-y-1/2 rounded-full border bg-background/90 p-1.5 shadow-sm transition-colors hover:bg-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <ChevronRight className="size-4" />
            </button>
            <span className="absolute bottom-2 right-2 rounded-full bg-background/90 px-2 py-0.5 text-[11px] font-medium tabular-nums shadow-sm">
              {currentIndex + 1} / {all.length}
            </span>
          </>
        ) : null}
      </div>

      {all.length > 1 ? (
        // The strip scrolls inside itself: the page never scrolls sideways.
        <div className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-1" data-testid="gallery-thumbnails">
          {all.map((image) => (
            <button
              key={image.id}
              type="button"
              onClick={() => setSelectedId(image.id)}
              aria-label={`Show image: ${image.alt ?? title}`}
              aria-current={image.id === current.id}
              className={cn(
                'size-16 shrink-0 overflow-hidden rounded-lg border-2 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:size-20',
                image.id === current.id ? 'border-primary' : 'border-border hover:border-muted-foreground/50',
              )}
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={image.url} alt="" loading="lazy" decoding="async" className="size-full object-cover" />
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
