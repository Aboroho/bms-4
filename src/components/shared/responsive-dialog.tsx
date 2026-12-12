'use client';

import * as React from 'react';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { cn } from '@/lib/utils';

/**
 * One dialog definition, two presentations.
 *
 * A form with a dozen fields inside a centred modal on a phone is cramped: the
 * keyboard covers half of it and there is no room to scroll comfortably. Below
 * `md` this renders as a full-height drawer from the bottom of the screen, which
 * is where a thumb can reach and where the keyboard leaves a usable viewport. On
 * a desktop it stays an ordinary dialog.
 *
 * `useMediaQuery` reads matchMedia on the client only, so the first server render
 * (and hydration) always produces the dialog — the drawer appears a frame later
 * rather than causing a mismatch.
 */
export function useIsMobile(query = '(max-width: 767px)'): boolean {
  const [isMobile, setIsMobile] = React.useState(false);
  React.useEffect(() => {
    const media = window.matchMedia(query);
    const update = () => setIsMobile(media.matches);
    update();
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, [query]);
  return isMobile;
}

export function ResponsiveDialog({
  open,
  onOpenChange,
  title,
  description,
  children,
  footer,
  className,
  contentClassName,
  /** Desktop maximum width; the mobile drawer always spans the full screen. */
  maxWidth = 'max-w-lg',
  /**
   * How the dialog presents on mobile. 'drawer' (default) is a full-height
   * bottom sheet for larger forms. 'dialog' uses a compact full-width bottom
   * sheet on mobile (not full-screen) for confirmations/actions.
   */
  mobilePresentation = 'drawer',
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: React.ReactNode;
  description?: React.ReactNode;
  children: React.ReactNode;
  footer?: React.ReactNode;
  className?: string;
  contentClassName?: string;
  maxWidth?: string;
  mobilePresentation?: 'drawer' | 'dialog';
}) {
  const isMobile = useIsMobile();

  if (isMobile && mobilePresentation === 'drawer') {
    return (
      <Sheet open={open} onOpenChange={onOpenChange}>
        <SheetContent
          side="bottom"
          className={cn(
            // Full-screen drawer: no rounded top, no leftover strip of page behind.
            'h-[100dvh] max-h-[100dvh] w-full gap-0 overflow-hidden rounded-none border-0 p-0',
            className,
          )}
        >
          <SheetHeader className="shrink-0 border-b px-4 pb-3 pt-[max(0.75rem,env(safe-area-inset-top))] pr-12 text-left">
            <SheetTitle>{title}</SheetTitle>
            {description ? <SheetDescription className="text-xs">{description}</SheetDescription> : null}
          </SheetHeader>
          <div className={cn('min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-3', contentClassName)}>{children}</div>
          {footer ? (
            <SheetFooter className="shrink-0 flex-col items-stretch gap-2 border-t px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
              {footer}
            </SheetFooter>
          ) : null}
        </SheetContent>
      </Sheet>
    );
  }

  if (isMobile && mobilePresentation === 'dialog') {
    return (
      <Sheet open={open} onOpenChange={onOpenChange}>
        <SheetContent
          side="bottom"
          className={cn(
            'max-h-[88dvh] w-full gap-0 overflow-hidden rounded-t-2xl border-x-0 border-b-0 p-0',
            className,
          )}
        >
          <div className="mx-auto mt-2 h-1 w-9 shrink-0 rounded-full bg-muted-foreground/30" aria-hidden />
          <SheetHeader className="shrink-0 border-b px-4 pb-3 pt-2 pr-12 text-left">
            <SheetTitle className="text-base leading-snug">{title}</SheetTitle>
            {description ? <SheetDescription className="text-xs">{description}</SheetDescription> : null}
          </SheetHeader>
          <div className={cn('min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-4', contentClassName)}>{children}</div>
          {footer ? (
            <SheetFooter className="shrink-0 border-t bg-background px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
              <div className="flex w-full flex-col-reverse gap-2">{footer}</div>
            </SheetFooter>
          ) : null}
        </SheetContent>
      </Sheet>
    );
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className={cn(maxWidth, 'flex max-h-[calc(100dvh-3rem)] flex-col gap-0 overflow-hidden p-0', className)}>
        <DialogHeader className="shrink-0 border-b px-5 py-3 pr-12 text-left">
          <DialogTitle>{title}</DialogTitle>
          {description ? <DialogDescription className="text-xs">{description}</DialogDescription> : null}
        </DialogHeader>
        <div className={cn('min-h-0 flex-1 overflow-y-auto px-5 py-4', contentClassName)}>{children}</div>
        {footer ? <DialogFooter className="shrink-0 flex-col-reverse gap-2 border-t px-4 py-3 sm:flex-row sm:items-center sm:justify-end sm:px-5">{footer}</DialogFooter> : null}
      </DialogContent>
    </Dialog>
  );
}
