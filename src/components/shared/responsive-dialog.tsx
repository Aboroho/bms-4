'use client';

import * as React from 'react';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { DraggableBottomSheet } from '@/components/shared/draggable-bottom-sheet';
import { cn } from '@/lib/utils';

/** Client-side mobile breakpoint used by responsive dialogs and list filters. */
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

/**
 * One dialog definition, two presentations. Mobile forms use the shared
 * Draggable Bottom Sheet: each instance supplies its own default height, only
 * the fixed handle resizes it, and content scrolls independently. Field focus
 * expands the sheet to the visual viewport; header and actions stay in the scroll flow.
 *
 * Sizing is instance-specific: `className` keeps its existing shared
 * presentation role, while `desktopClassName` (applied ONLY to the desktop
 * dialog panel, LAST so tailwind-merge lets it override the generic
 * `max-w-lg`/`max-h` defaults) and `mobileSheetClassName` (applied ONLY to
 * the mobile sheet panel) let ONE dialog take over the viewport without
 * changing any other dialog's defaults. `mobileFullHeightRatio` scales the
 * mobile sheet's "full" resting height (1 = full viewport, the default).
 */
export function ResponsiveDialog({
  open,
  onOpenChange,
  title,
  description,
  children,
  footer,
  className,
  contentClassName,
  desktopClassName,
  mobileSheetClassName,
  mobileFullHeightRatio = 1,
  maxWidth = 'max-w-lg',
  mobilePresentation = 'bottom-sheet',
  mobileDefaultHeight,
  mobileDefaultMode,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: React.ReactNode;
  description?: React.ReactNode;
  children: React.ReactNode;
  footer?: React.ReactNode;
  className?: string;
  contentClassName?: string;
  /** Applied only to the DESKTOP dialog panel, after the generic defaults. */
  desktopClassName?: string;
  /** Applied only to the MOBILE sheet panel, after the generic defaults. */
  mobileSheetClassName?: string;
  /** Mobile "full" mode resting height as a fraction of the viewport (≤ 1). */
  mobileFullHeightRatio?: number;
  maxWidth?: string;
  mobilePresentation?: 'bottom-sheet' | 'dialog';
  /** Manually selected viewport-height ratio for this instance's mobile sheet. */
  mobileDefaultHeight: number;
  /** Resting mode the mobile sheet opens in ('full' for full-screen surfaces). */
  mobileDefaultMode?: 'default' | 'full';
}) {
  const isMobile = useIsMobile();

  if (isMobile) {
    return (
      <DraggableBottomSheet
        open={open}
        onOpenChange={onOpenChange}
        title={title}
        description={description}
        defaultHeight={mobileDefaultHeight}
        defaultMode={mobileDefaultMode}
        fullHeightRatio={mobileFullHeightRatio}
        className={cn(mobilePresentation === 'dialog' && 'rounded-t-2xl', className, mobileSheetClassName)}
        scrollClassName={cn('px-4', mobilePresentation === 'dialog' && 'pt-3', contentClassName)}
      >
        <div className="space-y-4">
          {children}
          {footer ? (
            <div className="flex w-full flex-col-reverse gap-2 border-t border-border/80 pt-4 [&>*]:w-full">
              {footer}
            </div>
          ) : null}
        </div>
      </DraggableBottomSheet>
    );
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className={cn(maxWidth, 'flex max-h-[calc(100dvh-3rem)] flex-col gap-0 overflow-hidden p-0', className, desktopClassName)}>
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
