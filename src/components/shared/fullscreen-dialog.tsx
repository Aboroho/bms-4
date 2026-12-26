'use client';

import * as React from 'react';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { useIsMobile } from '@/components/shared/responsive-dialog';
import { cn } from '@/lib/utils';
import { can } from '@/lib/auth/authorize';

/**
 * A dialog that owns the whole screen on a phone and is a large centred window
 * on a desktop.
 *
 * The important part is HOW the two are chosen. Tailwind's `sm:`/`md:` prefixes
 * are viewport media queries, so a "mobile" layout written with them stops being
 * mobile the moment the viewport crosses the breakpoint. That is exactly what
 * went wrong in the product picker: it was full-screen and then turned into a
 * centred desktop modal while the person was using it, because selecting a
 * product re-rendered the dialog and the `sm:` classes won on any viewport wider
 * than 640px — a phone held sideways, a tablet, or a browser window that is not
 * maximised.
 *
 * Here the decision comes from `useIsMobile`, the same matchMedia query the rest
 * of the app already uses for its drawers, and the two presentations get
 * *different* class sets rather than one set layered with prefixes. Nothing can
 * leak across the boundary.
 */
export function FullScreenDialog({
  open,
  onOpenChange,
  title,
  description,
  children,
  className,
  hideMobileHeader = false,
  mobileHeaderOwnsClose = false,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: React.ReactNode;
  description?: React.ReactNode;
  children: React.ReactNode;
  /** Extra classes for the frame; the viewport rules above always win for size. */
  className?: string;
  /** Let a mobile scroll container include its own non-sticky title. */
  hideMobileHeader?: boolean;
  /**
   * The mobile body's own header renders its close button (aligned with its
   * title, inside the sticky bar), so the frame-level floating close is
   * suppressed on mobile instead of hovering over scrolled content.
   */
  mobileHeaderOwnsClose?: boolean;
}) {
  const isMobile = useIsMobile();

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        showCloseButton={!(isMobile && hideMobileHeader && mobileHeaderOwnsClose)}
        closeButtonClassName={isMobile ? 'top-[max(1rem,env(safe-area-inset-top))] right-3' : undefined}
        className={cn(
          'flex flex-col gap-0 p-0',
          isMobile
            ? // Phone: pinned to all four edges, no rounding, no transform, no
              // max-height. The dialog primitive centres itself with a translate
              // and caps itself with calc(100dvh - 2rem); both are undone here so
              // the frame is exactly the viewport and nothing peeks out behind it.
              'top-0 left-0 h-[100dvh] max-h-[100dvh] w-screen max-w-none translate-x-0 translate-y-0 rounded-none border-0'
            : 'h-[88vh] max-h-[88vh] w-full sm:max-w-5xl',
          className,
        )}
      >
        {!(isMobile && hideMobileHeader) ? (
          <DialogHeader
            className={cn(
              'shrink-0 border-b px-4 pb-3 pr-12 text-left md:px-6',
              isMobile ? 'pt-[max(0.75rem,env(safe-area-inset-top))]' : 'pt-3',
            )}
          >
            <DialogTitle>{title}</DialogTitle>
            {description ? <DialogDescription className="text-xs">{description}</DialogDescription> : null}
          </DialogHeader>
        ) : null}
        {children}
      </DialogContent>
    </Dialog>
  );
}
