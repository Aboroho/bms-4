'use client';

import * as React from 'react';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogPortal, DialogTitle } from '@/components/ui/dialog';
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

/** Radix DismissableLayer event shape (structural — no extra dependency). */
type RadixPointerDownOutsideEvent = CustomEvent<{ originalEvent: PointerEvent }>;

/**
 * One dialog definition, two presentations. Mobile forms use the shared
 * Draggable Bottom Sheet: each instance supplies its own default height, only
 * the fixed handle resizes it, and content scrolls independently. Field focus
 * expands the sheet to the visual viewport; header and actions stay in the scroll flow.
 *
 * `modal={false}` opts ONE dialog out of the Radix modal machinery (body
 * pointer lock, focus trap, scroll lock, overlay). It exists for dialogs
 * that host third-party overlays appended to `document.body` — e.g. the
 * Google Picker iframe — which a modal dialog would make unclickable (body
 * `pointer-events: none`), steal focus from (trapped FocusScope), and
 * dismiss on the first outside pointerdown. Non-modal instances render
 * their own dim overlay and lock body scrolling explicitly, so nothing else
 * about their presentation changes.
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
  maxWidth = 'max-w-lg',
  modal = true,
  onPointerDownOutside,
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
  maxWidth?: string;
  /** Set false only for dialogs that must stay interactive beside foreign overlays (Google Picker). */
  modal?: boolean;
  onPointerDownOutside?: (event: RadixPointerDownOutsideEvent) => void;
  mobilePresentation?: 'bottom-sheet' | 'dialog';
  /** Manually selected viewport-height ratio for this instance's mobile sheet. */
  mobileDefaultHeight: number;
  /** Resting mode the mobile sheet opens in ('full' for full-screen surfaces). */
  mobileDefaultMode?: 'default' | 'full';
}) {
  const isMobile = useIsMobile();

  // Non-modal Radix dialogs lock no scrolling: keep body scrolling behind
  // the dialog disabled explicitly for the same behavior as modal.
  React.useEffect(() => {
    if (isMobile || modal || !open) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, [isMobile, modal, open]);

  if (isMobile) {
    return (
      <DraggableBottomSheet
        open={open}
        onOpenChange={onOpenChange}
        title={title}
        description={description}
        defaultHeight={mobileDefaultHeight}
        defaultMode={mobileDefaultMode}
        modal={modal}
        className={cn(mobilePresentation === 'dialog' && 'rounded-t-2xl', className)}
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
    <Dialog open={open} onOpenChange={onOpenChange} modal={modal}>
      {!modal && open ? (
        <DialogPortal>
          {/*
            Radix renders no overlay for non-modal dialogs. This dim restores
            the familiar backdrop WITHOUT reintroducing the modal machinery:
            it is a plain div (no pointer lock, no focus trap), sits below the
            dialog content (z-40 vs z-50) and far below the Google Picker
            iframe, and clicking it closes the dialog like a modal backdrop.
          */}
          <div
            data-bms-non-modal-dim=""
            className="fixed inset-0 z-40 bg-black/40 backdrop-blur-[3px] dark:bg-black/65"
            aria-hidden="true"
            onClick={() => onOpenChange(false)}
          />
        </DialogPortal>
      ) : null}
      <DialogContent
        className={cn(maxWidth, 'flex max-h-[calc(100dvh-3rem)] flex-col gap-0 overflow-hidden p-0', className)}
        onPointerDownOutside={onPointerDownOutside}
      >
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
