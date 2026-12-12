'use client';

import * as React from 'react';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Drawer, DrawerContent, DrawerDescription, DrawerFooter, DrawerHeader, DrawerTitle } from '@/components/ui/drawer';
import { cn } from '@/lib/utils';

/**
 * One dialog definition, two presentations.
 *
 * A form with a dozen fields inside a centred modal on a phone is cramped: the
 * keyboard covers half of it and there is no room to scroll comfortably. Below
 * `md` this renders as a bottom snap drawer (vaul) so it's reachable by thumb
 * and consistent with the rest of the mobile drawer experience. On desktop it
 * stays an ordinary dialog.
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
    const snapPoints: (number | string)[] = [0.92, 1];
    return (
      <MobileSnapDrawer
        open={open}
        onOpenChange={onOpenChange}
        snapPoints={snapPoints}
        defaultSnap={1}
        contentClassName={cn(
          // Full-height drawer feel while keeping snap behavior.
          'mt-0 h-[100dvh] max-h-[100dvh] w-full gap-0 overflow-hidden rounded-none border-0 p-0',
          className,
        )}
        header={
          <DrawerHeader className="shrink-0 border-b px-4 pb-3 pt-[max(0.75rem,env(safe-area-inset-top))] pr-12 text-left">
            <DrawerTitle>{title}</DrawerTitle>
            {description ? <DrawerDescription className="text-xs">{description}</DrawerDescription> : null}
          </DrawerHeader>
        }
        footer={
          footer ? (
            <DrawerFooter className="shrink-0 flex-col items-stretch gap-2 border-t px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
              {footer}
            </DrawerFooter>
          ) : null
        }
      >
        <div className={cn('min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-3', contentClassName)}>{children}</div>
      </MobileSnapDrawer>
    );
  }

  if (isMobile && mobilePresentation === 'dialog') {
    const snapPoints: (number | string)[] = [0.55, 0.88];
    return (
      <MobileSnapDrawer
        open={open}
        onOpenChange={onOpenChange}
        snapPoints={snapPoints}
        defaultSnap={0.88}
        contentClassName={cn(
          'max-h-[96dvh] w-full gap-0 overflow-hidden rounded-t-2xl border-x-0 border-b-0 p-0',
          className,
        )}
        header={
          <DrawerHeader className="shrink-0 border-b px-4 pb-3 pt-2 pr-12 text-left">
            <DrawerTitle className="text-base leading-snug">{title}</DrawerTitle>
            {description ? <DrawerDescription className="text-xs">{description}</DrawerDescription> : null}
          </DrawerHeader>
        }
        footer={
          footer ? (
            <DrawerFooter className="shrink-0 border-t bg-background px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
              <div className="flex w-full flex-col-reverse gap-2">{footer}</div>
            </DrawerFooter>
          ) : null
        }
      >
        <div className={cn('min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-4', contentClassName)}>{children}</div>
      </MobileSnapDrawer>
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

function MobileSnapDrawer({
  open,
  onOpenChange,
  snapPoints,
  defaultSnap,
  contentClassName,
  header,
  children,
  footer,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  snapPoints: (number | string)[];
  defaultSnap: number | string;
  contentClassName?: string;
  header: React.ReactNode;
  children: React.ReactNode;
  footer?: React.ReactNode;
}) {
  const [snap, setSnap] = React.useState<number | string | null>(defaultSnap);

  React.useEffect(() => {
    if (open) setSnap(defaultSnap);
  }, [open, defaultSnap]);

  return (
    <Drawer
      open={open}
      onOpenChange={(next) => {
        onOpenChange(next);
        if (next) setSnap(defaultSnap);
      }}
      snapPoints={snapPoints}
      activeSnapPoint={snap}
      setActiveSnapPoint={setSnap}
      fadeFromIndex={0}
    >
      <DrawerContent className={contentClassName}>
        {header}
        {children}
        {footer}
      </DrawerContent>
    </Drawer>
  );
}
