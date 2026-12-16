'use client';

import * as React from 'react';
import { X } from 'lucide-react';
import {
  Drawer,
  DrawerClose,
  DrawerContent,
  DrawerDescription,
  DrawerHandle,
  DrawerHeader,
  DrawerTitle,
} from '@/components/ui/drawer';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

/**
 * Shared mobile snap surface. The grab handle owns drawer gestures while the
 * content region is explicitly scroll-only, keeping an upward scroll from
 * stealing a swipe and keeping long forms usable at either snap point.
 */
export function MobileSnapDrawer({
  open,
  onOpenChange,
  title,
  description,
  initialSnap = 'peek',
  children,
  className,
  scrollClassName,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: React.ReactNode;
  description?: React.ReactNode;
  initialSnap?: 'peek' | 'full';
  children: React.ReactNode;
  className?: string;
  scrollClassName?: string;
}) {
  const openingSnap = initialSnap === 'full' ? 1 : 0.62;
  const snapPoints = [0.62, 1];
  const [snap, setSnap] = React.useState<number | string | null>(openingSnap);
  const handlePointerStart = React.useRef<{ pointerId: number; pageY: number } | null>(null);

  const onHandleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      setSnap(1);
    } else if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (snap === 1) setSnap(0.62);
      else onOpenChange(false);
    } else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      setSnap((current) => (current === 1 ? 0.62 : 1));
    }
  };

  React.useEffect(() => {
    if (open) setSnap(openingSnap);
    else handlePointerStart.current = null;
  }, [open, openingSnap]);

  const revealFocusedControl = React.useCallback((target: HTMLElement) => {
    setSnap(1);
    window.requestAnimationFrame(() => {
      if (!target.isConnected) return;
      const viewport = window.visualViewport;
      const visibleTop = viewport?.offsetTop ?? 0;
      const visibleBottom = visibleTop + (viewport?.height ?? window.innerHeight);
      const bounds = target.getBoundingClientRect();
      if (bounds.top < visibleTop + 12 || bounds.bottom > visibleBottom - 16) {
        target.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' });
      }
    });
  }, []);

  const onDocumentFocus = React.useCallback(
    (event: FocusEvent) => {
      const target = event.target;
      if (!(target instanceof HTMLElement)) return;
      if (!target.matches('input:not([type="button"]):not([type="submit"]):not([type="reset"]), textarea, select, [contenteditable="true"]')) return;
      revealFocusedControl(target);
    },
    [revealFocusedControl],
  );

  React.useEffect(() => {
    if (!open) return;
    const onViewportResize = () => {
      const active = document.activeElement;
      if (active instanceof HTMLElement && active.matches('input:not([type="button"]):not([type="submit"]):not([type="reset"]), textarea, select, [contenteditable="true"]')) {
        revealFocusedControl(active);
      }
    };
    document.addEventListener('focusin', onDocumentFocus, true);
    window.addEventListener('resize', onViewportResize);
    window.visualViewport?.addEventListener('resize', onViewportResize);
    return () => {
      document.removeEventListener('focusin', onDocumentFocus, true);
      window.removeEventListener('resize', onViewportResize);
      window.visualViewport?.removeEventListener('resize', onViewportResize);
    };
  }, [open, onDocumentFocus, revealFocusedControl]);

  const handleOpenChange = (next: boolean) => {
    if (next) {
      setSnap(openingSnap);
    } else {
      handlePointerStart.current = null;
    }
    onOpenChange(next);
  };

  const onHandlePointerRelease = (event: React.PointerEvent<HTMLDivElement>) => {
    const start = handlePointerStart.current;
    handlePointerStart.current = null;
    if (!open || !start || start.pointerId !== event.pointerId) return;
    const verticalDelta = event.pageY - start.pageY;
    if (verticalDelta > 20) {
      // A downward handle swipe dismisses from either snap point, including full-height.
      onOpenChange(false);
    } else if (verticalDelta < -12) {
      // A short upward handle swipe always reaches the expanded snap point.
      setSnap(1);
    }
  };

  return (
    <Drawer
      open={open}
      onOpenChange={handleOpenChange}
      snapPoints={snapPoints}
      activeSnapPoint={snap}
      setActiveSnapPoint={setSnap}
      fadeFromIndex={initialSnap === 'full' ? 1 : 0}
      fixed
      handleOnly
      autoFocus
      repositionInputs
    >
      <DrawerContent
        showHandle={false}
        data-mobile-snap-drawer=""
        className={cn(
          'mt-0 flex h-[100dvh] max-h-[100dvh] w-full flex-col gap-0 overflow-hidden rounded-t-3xl border-x-0 border-b-0 p-0 transition-[height] duration-200 ease-out',
          className,
        )}
        onPointerDownCapture={(event) => {
          const target = event.target;
          handlePointerStart.current =
            target instanceof Element && target.closest('[data-mobile-snap-handle]')
              ? { pointerId: event.pointerId, pageY: event.pageY }
              : null;
        }}
        onPointerUpCapture={onHandlePointerRelease}
        onPointerCancelCapture={() => {
          handlePointerStart.current = null;
        }}
      >
        <DrawerHandle
          preventCycle
          data-mobile-snap-handle=""
          aria-hidden={false}
          aria-label={snap === 1 ? 'Collapse drawer' : 'Expand drawer'}
          aria-expanded={snap === 1}
          role="button"
          tabIndex={0}
          onKeyDown={onHandleKeyDown}
          className="h-11 w-full cursor-grab touch-none items-center pb-2 pt-[max(0.5rem,env(safe-area-inset-top))]"
        >
          <span className="h-1.5 w-11 rounded-full bg-muted-foreground/35" aria-hidden="true" />
        </DrawerHandle>
        <div
          data-mobile-snap-scroll=""
          className={cn(
            'mobile-snap-scroll min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-[max(1.25rem,env(safe-area-inset-bottom))] pt-2',
            scrollClassName,
          )}
          onFocusCapture={(event) => onDocumentFocus(event.nativeEvent)}
        >
          <div className="mb-4 flex items-start justify-between gap-3 border-b border-border/80 pb-3">
            <DrawerHeader className="min-w-0 flex-1 gap-1 p-0 text-left">
              <DrawerTitle>{title}</DrawerTitle>
              {description ? <DrawerDescription>{description}</DrawerDescription> : null}
            </DrawerHeader>
            <DrawerClose asChild>
              <Button type="button" size="icon" variant="ghost" aria-label="Close drawer" className="-mr-2 -mt-1 shrink-0">
                <X className="size-4" aria-hidden="true" />
              </Button>
            </DrawerClose>
          </div>
          {children}
        </div>
      </DrawerContent>
    </Drawer>
  );
}
