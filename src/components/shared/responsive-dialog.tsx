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
}) {
  const isMobile = useIsMobile();

  if (isMobile) {
    return (
      <Sheet open={open} onOpenChange={onOpenChange}>
        <SheetContent
          side="bottom"
          className={cn(
            // Full-screen drawer: no rounded top, no leftover strip of page behind.
            'h-[100dvh] max-h-[100dvh] w-full gap-0 rounded-none border-0 p-0',
            className,
          )}
        >
          <SheetHeader className="border-b px-4 py-3 text-left">
            <SheetTitle>{title}</SheetTitle>
            {description ? <SheetDescription className="text-xs">{description}</SheetDescription> : null}
          </SheetHeader>
          <div className={cn('flex-1 overflow-y-auto overscroll-contain px-4 py-3', contentClassName)}>{children}</div>
          {footer ? <SheetFooter className="flex-row items-center justify-end gap-2 border-t px-4 py-3">{footer}</SheetFooter> : null}
        </SheetContent>
      </Sheet>
    );
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className={cn(maxWidth, 'max-h-[calc(100dvh-3rem)] gap-0 p-0', className)}>
        <DialogHeader className="border-b px-5 py-3 text-left">
          <DialogTitle>{title}</DialogTitle>
          {description ? <DialogDescription className="text-xs">{description}</DialogDescription> : null}
        </DialogHeader>
        <div className={cn('overflow-y-auto px-5 py-4', contentClassName)}>{children}</div>
        {footer ? <DialogFooter className="flex-row items-center justify-end gap-2 border-t px-5 py-3">{footer}</DialogFooter> : null}
      </DialogContent>
    </Dialog>
  );
}
