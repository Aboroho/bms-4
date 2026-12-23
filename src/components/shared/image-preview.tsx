'use client';

import * as React from 'react';
import { X } from 'lucide-react';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { useIsMobile } from '@/components/shared/responsive-dialog';
import { cn } from '@/lib/utils';

/**
 * The smallest shared image-preview primitive.
 *
 * Desktop opens a modal dialog with the image letterboxed inside it; a phone
 * gets a true full-viewport viewer (the draggable bottom sheet used by form
 * dialogs would crop a photo and drag under the thumb). Opening a preview
 * never navigates — pages layer their own link/Info control beside it.
 */
export function ImagePreview({ src, alt, children, className }: { src: string | null; alt: string; children: React.ReactNode; className?: string }) {
  const [open, setOpen] = React.useState(false);
  const isMobile = useIsMobile();

  if (!src) return <span className={className}>{children}</span>;

  return (
    <>
      <button
        type="button"
        onClick={(event) => {
          event.preventDefault();
          event.stopPropagation();
          setOpen(true);
        }}
        aria-label={`Preview image of ${alt}`}
        className={cn('block cursor-zoom-in focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring', className)}
      >
        {children}
      </button>
      {open ? (
        isMobile ? (
          <div
            role="dialog"
            aria-label={`Image preview of ${alt}`}
            className="fixed inset-0 z-[100] flex items-center justify-center bg-black/90 p-3"
            onClick={() => setOpen(false)}
          >
            <button
              type="button"
              aria-label="Close image preview"
              onClick={() => setOpen(false)}
              className="absolute right-3 top-3 flex size-10 items-center justify-center rounded-full bg-black/60 text-white"
            >
              <X className="size-5" />
            </button>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={src} alt={alt} className="max-h-full max-w-full object-contain" />
          </div>
        ) : (
          <Dialog open onOpenChange={(next) => setOpen(next)}>
            <DialogContent className="max-w-3xl border-none bg-black/90 p-2 sm:max-w-3xl">
              <DialogTitle className="sr-only">{`Image preview of ${alt}`}</DialogTitle>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={src} alt={alt} className="mx-auto max-h-[calc(100dvh-4rem)] w-auto max-w-full object-contain" />
            </DialogContent>
          </Dialog>
        )
      ) : null}
    </>
  );
}

/** Standalone photo block with placeholder, sized by the caller's className. */
export function PreviewableImage({
  src,
  alt,
  className,
  placeholder = null,
}: {
  src: string | null;
  alt: string;
  /** Size/shape classes for the image box, e.g. `size-14 rounded-md`. */
  className?: string;
  placeholder?: React.ReactNode;
}) {
  const box = cn('shrink-0 overflow-hidden rounded-md border', className);
  return (
    <ImagePreview src={src} alt={alt} className={box}>
      {src ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img loading="lazy" decoding="async" src={src} alt="" className="size-full object-cover" />
      ) : (
        <span className={cn('flex size-full items-center justify-center bg-muted text-muted-foreground')}>{placeholder}</span>
      )}
    </ImagePreview>
  );
}
