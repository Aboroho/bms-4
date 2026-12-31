'use client';

import * as React from 'react';
import { Drawer as DrawerPrimitive } from 'vaul';
import { cn } from '@/lib/utils';
import { useOverlayHistoryBypassed, useOverlayHistoryGuard } from '@/lib/overlay-history';

function Drawer({ shouldScaleBackground = false, ...props }: React.ComponentProps<typeof DrawerPrimitive.Root>) {
  /*
   * Registered with the shared overlay-history stack (see
   * `@/lib/overlay-history`) — EXCEPT under a bypass provider: a bypassed
   * drawer owns a REAL history entry itself (e.g. the media viewer's
   * `?file=` URL on mobile), so it must not stack a sentinel on top. The
   * guard hook already skips registration when bypassed; this render
   * branch passes the caller's props through untouched, mirroring Dialog.
   */
  const bypassed = useOverlayHistoryBypassed();
  const guard = useOverlayHistoryGuard(props.open, props.defaultOpen, props.onOpenChange);
  if (bypassed) return <DrawerPrimitive.Root data-slot="drawer" shouldScaleBackground={shouldScaleBackground} {...props} />;
  return <DrawerPrimitive.Root data-slot="drawer" shouldScaleBackground={shouldScaleBackground} {...props} open={guard.open} onOpenChange={guard.onOpenChange} />;
}

function DrawerTrigger({ ...props }: React.ComponentProps<typeof DrawerPrimitive.Trigger>) {
  return <DrawerPrimitive.Trigger data-slot="drawer-trigger" {...props} />;
}

function DrawerPortal({ ...props }: React.ComponentProps<typeof DrawerPrimitive.Portal>) {
  return <DrawerPrimitive.Portal data-slot="drawer-portal" {...props} />;
}

function DrawerClose({ ...props }: React.ComponentProps<typeof DrawerPrimitive.Close>) {
  return <DrawerPrimitive.Close data-slot="drawer-close" {...props} />;
}

function DrawerOverlay({ className, ...props }: React.ComponentProps<typeof DrawerPrimitive.Overlay>) {
  return (
    <DrawerPrimitive.Overlay
      data-slot="drawer-overlay"
      className={cn('fixed inset-0 z-50 bg-black/40 backdrop-blur-[2px] dark:bg-black/65', className)}
      {...props}
    />
  );
}

const DrawerContent = React.forwardRef<
  React.ElementRef<typeof DrawerPrimitive.Content>,
  React.ComponentPropsWithoutRef<typeof DrawerPrimitive.Content> & { showHandle?: boolean; overlay?: React.ReactNode }
>(function DrawerContent({ className, children, showHandle = true, overlay, ...props }, ref) {
  return (
    <DrawerPortal>
      <DrawerOverlay />
      {/*
        Optional extra backdrop node. Radix renders no overlay for non-modal
        drawers; callers that opt out of modal (e.g. to host the Google
        Picker beside the sheet) pass their own dim here so the visual
        matches the modal presentation.
      */}
      {overlay}
      <DrawerPrimitive.Content
        ref={ref}
        data-slot="drawer-content"
        className={cn(
          'fixed inset-x-0 bottom-0 z-50 mt-24 flex h-auto max-h-[96dvh] flex-col rounded-t-3xl border border-border bg-card text-card-foreground shadow-2xl shadow-black/15 outline-none',
          className,
        )}
        {...props}
      >
        {showHandle ? <div className="mx-auto mt-3 mb-1 h-1.5 w-10 shrink-0 rounded-full bg-muted-foreground/30" aria-hidden /> : null}
        {children}
      </DrawerPrimitive.Content>
    </DrawerPortal>
  );
});

function DrawerHandle({ className, ...props }: React.ComponentProps<typeof DrawerPrimitive.Handle>) {
  return <DrawerPrimitive.Handle data-slot="drawer-handle" className={cn('mx-auto flex shrink-0 justify-center', className)} {...props} />;
}

function DrawerHeader({ className, ...props }: React.ComponentProps<'div'>) {
  return <div data-slot="drawer-header" className={cn('flex flex-col gap-1 p-4 text-left', className)} {...props} />;
}

function DrawerFooter({ className, ...props }: React.ComponentProps<'div'>) {
  return <div data-slot="drawer-footer" className={cn('mt-auto flex flex-col gap-2 p-4', className)} {...props} />;
}

function DrawerTitle({ className, ...props }: React.ComponentProps<typeof DrawerPrimitive.Title>) {
  return <DrawerPrimitive.Title data-slot="drawer-title" className={cn('text-base font-semibold text-foreground', className)} {...props} />;
}

function DrawerDescription({ className, ...props }: React.ComponentProps<typeof DrawerPrimitive.Description>) {
  return <DrawerPrimitive.Description data-slot="drawer-description" className={cn('text-sm text-muted-foreground', className)} {...props} />;
}

export { Drawer, DrawerClose, DrawerContent, DrawerDescription, DrawerFooter, DrawerHandle, DrawerHeader, DrawerOverlay, DrawerPortal, DrawerTitle, DrawerTrigger };
