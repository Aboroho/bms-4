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

const PEEK_SNAP_POINT = 0.62;
const EXPANDED_SNAP_POINT = 0.95;
const KEYBOARD_OPEN_THRESHOLD = 100;
const VIEWPORT_SETTLE_DELAY = 140;
const FOCUS_REVEAL_DELAY = 240;
const BOUNDARY_DRAG_THRESHOLD = 24;
const FAST_BOUNDARY_SWIPE_VELOCITY = 0.7;
const MOBILE_SNAP_POINTS = [PEEK_SNAP_POINT, EXPANDED_SNAP_POINT];

const FOCUSABLE_CONTROL_SELECTOR = [
  'input:not([type="button"]):not([type="submit"]):not([type="reset"]):not([type="checkbox"]):not([type="radio"]):not([type="file"]):not([type="image"]):not([type="range"]):not([type="color"]):not([type="hidden"])',
  'textarea',
  'select',
  '[contenteditable="true"]',
].join(', ');

type SnapPoint = number | string | null;
type ScrollDirection = 'up' | 'down';
type HandleGesture = {
  pointerId: number;
  startY: number;
  startedAt: number;
  startOffset: number;
};
type BodyGesture = {
  pointerId: number | null;
  startX: number;
  lastX: number;
  startY: number;
  lastY: number;
  startedAt: number;
  scrollableAncestors: HTMLElement[];
  startedAtTop: boolean;
  startedAtBottom: boolean;
  boundaryDirection: ScrollDirection | null;
  boundaryStartY: number | null;
  boundaryStartedAt: number | null;
};
type KeyboardSession = {
  priorSnapPoint: SnapPoint;
  target: HTMLElement;
  baselineHeight: number;
  lastRevealViewportHeight: number;
  keyboardVisible: boolean;
  restored: boolean;
};

function getPageX(event: React.PointerEvent | React.TouchEvent): number {
  if ('changedTouches' in event) {
    const touch = event.changedTouches[0] ?? event.touches[0];
    return touch?.pageX ?? touch?.clientX ?? 0;
  }
  return event.pageX || event.clientX;
}

function getPageY(event: React.PointerEvent | React.TouchEvent): number {
  if ('changedTouches' in event) {
    const touch = event.changedTouches[0] ?? event.touches[0];
    return touch?.pageY ?? touch?.clientY ?? 0;
  }
  return event.pageY || event.clientY;
}

function getScrollableAncestors(target: HTMLElement, drawer: HTMLElement): HTMLElement[] {
  const scrollRegion = target.closest<HTMLElement>('[data-mobile-snap-scroll]');
  if (!scrollRegion || !drawer.contains(scrollRegion)) return [];

  const scrollable: HTMLElement[] = [];
  let element: HTMLElement | null = target;
  while (element) {
    const style = window.getComputedStyle(element);
    const overflowY = `${style.overflowY} ${style.overflow}`;
    const scrollClass = element.classList.contains('overflow-y-auto') ||
      element.classList.contains('overflow-y-scroll') ||
      element.classList.contains('overflow-auto') ||
      element.classList.contains('overflow-scroll');
    const hasVerticalOverflow = element.scrollHeight > element.clientHeight + 1;

    if (
      element === scrollRegion ||
      (hasVerticalOverflow && (/(auto|scroll)/.test(overflowY) || scrollClass))
    ) {
      scrollable.push(element);
    }
    if (element === scrollRegion) break;
    element = element.parentElement;
  }

  if (!scrollable.includes(scrollRegion)) scrollable.push(scrollRegion);
  return scrollable;
}

function canScrollInDirection(element: HTMLElement, direction: ScrollDirection): boolean {
  const maxScrollTop = Math.max(0, element.scrollHeight - element.clientHeight);
  if (maxScrollTop <= 1) return false;
  return direction === 'up' ? element.scrollTop < maxScrollTop - 1 : element.scrollTop > 1;
}

function isKeyboardControl(element: Element | null): element is HTMLElement {
  return element instanceof HTMLElement && element.matches(FOCUSABLE_CONTROL_SELECTOR);
}

/**
 * Shared mobile snap surface. The handle owns direct drawer drags; the content
 * remains a native nested scroll region, and only a drag that has reached every
 * scroll boundary is handed back to the drawer.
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
  const openingSnap: number = initialSnap === 'full' ? EXPANDED_SNAP_POINT : PEEK_SNAP_POINT;
  const snapPoints = MOBILE_SNAP_POINTS;
  const [snap, setSnapState] = React.useState<SnapPoint>(openingSnap);
  const snapRef = React.useRef<SnapPoint>(openingSnap);
  const handleGestureRef = React.useRef<HandleGesture | null>(null);
  const bodyGestureRef = React.useRef<BodyGesture | null>(null);
  const keyboardSessionRef = React.useRef<KeyboardSession | null>(null);
  const baselineViewportHeightRef = React.useRef(0);
  const viewportTimerRef = React.useRef<number | null>(null);
  const revealTimerRef = React.useRef<number | null>(null);
  const blurTimerRef = React.useRef<number | null>(null);

  const setSnap = React.useCallback<React.Dispatch<React.SetStateAction<SnapPoint>>>((value) => {
    const nextValue = typeof value === 'function' ? value(snapRef.current) : value;
    snapRef.current = nextValue;
    setSnapState(nextValue);
  }, []);

  const clearTimer = React.useCallback((timer: React.MutableRefObject<number | null>) => {
    if (timer.current !== null) {
      window.clearTimeout(timer.current);
      timer.current = null;
    }
  }, []);

  const revealFocusedControl = React.useCallback((target: HTMLElement) => {
    if (!target.isConnected) return;

    const viewport = window.visualViewport;
    const visibleTop = viewport?.offsetTop ?? 0;
    const visibleBottom = visibleTop + (viewport?.height ?? window.innerHeight);
    const scrollRegion = target.closest<HTMLElement>('[data-mobile-snap-scroll]');
    const regionBounds = scrollRegion?.getBoundingClientRect();
    const bounds = target.getBoundingClientRect();
    const safeTop = Math.max(visibleTop, regionBounds?.top ?? visibleTop) + 12;
    const safeBottom = Math.min(visibleBottom, regionBounds?.bottom ?? visibleBottom) - 16;

    if (bounds.top < safeTop || bounds.bottom > safeBottom) {
      target.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' });
    }
  }, []);

  const scheduleFocusedReveal = React.useCallback(
    (target: HTMLElement, delay = FOCUS_REVEAL_DELAY) => {
      clearTimer(revealTimerRef);
      revealTimerRef.current = window.setTimeout(() => {
        revealTimerRef.current = null;
        if (open && target.isConnected) revealFocusedControl(target);
      }, delay);
    },
    [clearTimer, open, revealFocusedControl],
  );

  const restoreKeyboardSnap = React.useCallback(
    (endSession: boolean) => {
      const session = keyboardSessionRef.current;
      if (!session) return;

      if (!session.restored) setSnap(session.priorSnapPoint);
      session.keyboardVisible = false;
      session.restored = true;
      clearTimer(revealTimerRef);
      if (endSession) keyboardSessionRef.current = null;
    },
    [clearTimer, setSnap],
  );

  React.useEffect(() => {
    if (!open) {
      clearTimer(viewportTimerRef);
      clearTimer(revealTimerRef);
      clearTimer(blurTimerRef);
      keyboardSessionRef.current = null;
      handleGestureRef.current = null;
      bodyGestureRef.current = null;
      return;
    }

    setSnap(openingSnap);
    const getViewportHeight = () => window.visualViewport?.height ?? window.innerHeight;
    baselineViewportHeightRef.current = Math.max(window.innerHeight, getViewportHeight());

    const updateViewport = () => {
      clearTimer(viewportTimerRef);
      viewportTimerRef.current = window.setTimeout(() => {
        viewportTimerRef.current = null;
        const session = keyboardSessionRef.current;
        const viewportHeight = getViewportHeight();

        if (!session) {
          baselineViewportHeightRef.current = Math.max(window.innerHeight, viewportHeight);
          return;
        }

        const keyboardIsVisible = session.baselineHeight - viewportHeight > KEYBOARD_OPEN_THRESHOLD;
        if (keyboardIsVisible) {
          const keyboardJustOpened = !session.keyboardVisible;
          const viewportChangedSignificantly =
            Math.abs(session.lastRevealViewportHeight - viewportHeight) > KEYBOARD_OPEN_THRESHOLD;
          session.keyboardVisible = true;
          session.restored = false;
          setSnap(EXPANDED_SNAP_POINT);
          if (keyboardJustOpened || viewportChangedSignificantly) {
            session.lastRevealViewportHeight = viewportHeight;
            scheduleFocusedReveal(session.target, VIEWPORT_SETTLE_DELAY);
          }
        } else if (session.keyboardVisible) {
          restoreKeyboardSnap(false);
        }
      }, VIEWPORT_SETTLE_DELAY);
    };

    const onDocumentFocus = (event: FocusEvent) => {
      const target = event.target;
      if (!(target instanceof Element) || !isKeyboardControl(target) || !target.closest('[data-mobile-snap-drawer]')) return;

      let session = keyboardSessionRef.current;
      if (!session) {
        const currentHeight = getViewportHeight();
        const baselineHeight = Math.max(baselineViewportHeightRef.current, window.innerHeight, currentHeight);
        session = {
          priorSnapPoint: snapRef.current,
          target,
          baselineHeight,
          lastRevealViewportHeight: currentHeight,
          keyboardVisible: baselineHeight - currentHeight > KEYBOARD_OPEN_THRESHOLD,
          restored: false,
        };
        keyboardSessionRef.current = session;
      } else {
        session.target = target;
        session.lastRevealViewportHeight = getViewportHeight();
      }

      setSnap(EXPANDED_SNAP_POINT);
      scheduleFocusedReveal(target);
    };

    const onDocumentBlur = () => {
      clearTimer(blurTimerRef);
      blurTimerRef.current = window.setTimeout(() => {
        blurTimerRef.current = null;
        const active = document.activeElement;
        if (!isKeyboardControl(active) || !active.closest('[data-mobile-snap-drawer]')) {
          restoreKeyboardSnap(true);
        }
      }, VIEWPORT_SETTLE_DELAY);
    };

    document.addEventListener('focusin', onDocumentFocus, true);
    document.addEventListener('focusout', onDocumentBlur, true);
    window.addEventListener('resize', updateViewport);
    window.visualViewport?.addEventListener('resize', updateViewport);

    return () => {
      document.removeEventListener('focusin', onDocumentFocus, true);
      document.removeEventListener('focusout', onDocumentBlur, true);
      window.removeEventListener('resize', updateViewport);
      window.visualViewport?.removeEventListener('resize', updateViewport);
      clearTimer(viewportTimerRef);
      clearTimer(revealTimerRef);
      clearTimer(blurTimerRef);
    };
  }, [clearTimer, open, openingSnap, restoreKeyboardSnap, scheduleFocusedReveal, setSnap]);

  const startHandleGesture = React.useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    const currentSnap = typeof snapRef.current === 'number' ? snapRef.current : PEEK_SNAP_POINT;
    const drawer = event.currentTarget;
    handleGestureRef.current = {
      pointerId: event.pointerId,
      startY: getPageY(event),
      startedAt: Date.now(),
      startOffset: window.innerHeight * (1 - currentSnap),
    };
    try {
      drawer.setPointerCapture(event.pointerId);
    } catch {
      // Pointer capture is not available in every test environment.
    }
    event.stopPropagation();
  }, []);

  const updateHandleGesture = React.useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    const gesture = handleGestureRef.current;
    if (!gesture || gesture.pointerId !== event.pointerId) return;

    const drawer = event.currentTarget;
    const draggedDistance = gesture.startY - getPageY(event);
    const expandedOffset = window.innerHeight * (1 - EXPANDED_SNAP_POINT);
    const closedResistanceLimit = window.innerHeight * 0.95;
    const offset = Math.min(closedResistanceLimit, Math.max(expandedOffset, gesture.startOffset - draggedDistance));
    drawer.classList.add('vaul-dragging');
    drawer.style.transition = 'none';
    drawer.style.transform = `translate3d(0, ${offset}px, 0)`;
    event.preventDefault();
    event.stopPropagation();
  }, []);

  const finishHandleGesture = React.useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      const gesture = handleGestureRef.current;
      if (!gesture || gesture.pointerId !== event.pointerId) return;

      const drawer = event.currentTarget;
      const releaseY = getPageY(event);
      const draggedDistance = gesture.startY - releaseY;
      const elapsed = Math.max(1, Date.now() - gesture.startedAt);
      const velocity = Math.abs(draggedDistance) / elapsed;
      const currentOffset = window.innerHeight * (1 - (typeof snapRef.current === 'number' ? snapRef.current : PEEK_SNAP_POINT));
      const releasedOffset = currentOffset - draggedDistance;
      const snapOffsets = snapPoints.map((snapPoint) => window.innerHeight * (1 - snapPoint));
      const nearestSnapIndex = snapOffsets.reduce(
        (nearest, offset, index) =>
          Math.abs(offset - releasedOffset) < Math.abs(snapOffsets[nearest] - releasedOffset) ? index : nearest,
        0,
      );

      handleGestureRef.current = null;
      drawer.classList.remove('vaul-dragging');
      event.stopPropagation();

      const isFastSwipe =
        Math.abs(draggedDistance) >= BOUNDARY_DRAG_THRESHOLD && velocity >= FAST_BOUNDARY_SWIPE_VELOCITY;
      if (isFastSwipe && draggedDistance > 0) {
        const expandedOffset = window.innerHeight * (1 - EXPANDED_SNAP_POINT);
        drawer.style.transition = 'transform 0.5s cubic-bezier(0.32, 0.72, 0, 1)';
        drawer.style.transform = `translate3d(0, ${expandedOffset}px, 0)`;
        setSnap(EXPANDED_SNAP_POINT);
      } else if (isFastSwipe && draggedDistance < 0) {
        drawer.style.transition = '';
        drawer.style.transform = '';
        onOpenChange(false);
      } else {
        const nextSnap = snapPoints[nearestSnapIndex];
        const nextOffset = snapOffsets[nearestSnapIndex];
        drawer.style.transition = 'transform 0.5s cubic-bezier(0.32, 0.72, 0, 1)';
        drawer.style.transform = `translate3d(0, ${nextOffset}px, 0)`;
        setSnap(nextSnap);
      }
    },
    [onOpenChange, setSnap, snapPoints],
  );

  const startBodyGesture = React.useCallback(
    (target: EventTarget | null, x: number, y: number, pointerId: number | null) => {
      const element = target instanceof HTMLElement ? target : target instanceof Element ? target.parentElement : null;
      const drawer = element?.closest<HTMLElement>('[data-mobile-snap-drawer]');
      if (!element || !drawer) {
        bodyGestureRef.current = null;
        return;
      }

      const scrollableAncestors = getScrollableAncestors(element, drawer);
      const startedAtTop = !scrollableAncestors.some((ancestor) => canScrollInDirection(ancestor, 'down'));
      const startedAtBottom = !scrollableAncestors.some((ancestor) => canScrollInDirection(ancestor, 'up'));
      bodyGestureRef.current = {
        pointerId,
        startX: x,
        lastX: x,
        startY: y,
        lastY: y,
        startedAt: Date.now(),
        scrollableAncestors,
        startedAtTop,
        startedAtBottom,
        boundaryDirection: null,
        boundaryStartY: null,
        boundaryStartedAt: null,
      };
    },
    [],
  );

  const updateBodyGesture = React.useCallback((x: number, y: number, pointerId: number | null) => {
    const gesture = bodyGestureRef.current;
    if (!gesture || (pointerId !== null && gesture.pointerId !== null && pointerId !== gesture.pointerId)) return;

    const distanceFromStartX = x - gesture.startX;
    const distanceFromStartY = y - gesture.startY;
    if (Math.abs(distanceFromStartX) > Math.abs(distanceFromStartY) && Math.abs(distanceFromStartX) > 8) {
      gesture.boundaryDirection = null;
      gesture.boundaryStartY = null;
      gesture.boundaryStartedAt = null;
      gesture.lastX = x;
      gesture.lastY = y;
      return;
    }
    if (Math.abs(distanceFromStartY) < 8) {
      gesture.lastX = x;
      gesture.lastY = y;
      return;
    }

    const direction: ScrollDirection = distanceFromStartY < 0 ? 'up' : 'down';
    const canContentScroll = gesture.scrollableAncestors.some((ancestor) => canScrollInDirection(ancestor, direction));
    if (canContentScroll) {
      gesture.boundaryDirection = null;
      gesture.boundaryStartY = null;
      gesture.boundaryStartedAt = null;
      gesture.lastX = x;
      gesture.lastY = y;
      return;
    }

    if (gesture.boundaryDirection !== direction) {
      const beganAtBoundary = direction === 'up' ? gesture.startedAtBottom : gesture.startedAtTop;
      gesture.boundaryStartY = beganAtBoundary ? gesture.startY : gesture.lastY;
      gesture.boundaryStartedAt = beganAtBoundary ? gesture.startedAt : Date.now();
    }
    gesture.boundaryDirection = direction;
    gesture.lastX = x;
    gesture.lastY = y;
  }, []);

  const finishBodyGesture = React.useCallback(
    (x: number | null, y: number | null, pointerId: number | null) => {
      const gesture = bodyGestureRef.current;
      if (!gesture || (pointerId !== null && gesture.pointerId !== null && pointerId !== gesture.pointerId)) return;

      if (x !== null && y !== null) updateBodyGesture(x, y, pointerId);
      bodyGestureRef.current = null;
      const direction = gesture.boundaryDirection;
      const boundaryStartY = gesture.boundaryStartY;
      const boundaryStartedAt = gesture.boundaryStartedAt;
      if (!direction || boundaryStartY === null || boundaryStartedAt === null) return;

      const releaseY = y ?? gesture.lastY;
      const boundaryDistance = Math.abs(releaseY - boundaryStartY);
      if (boundaryDistance < BOUNDARY_DRAG_THRESHOLD) return;

      const elapsed = Math.max(1, Date.now() - boundaryStartedAt);
      const velocity = boundaryDistance / elapsed;
      if (direction === 'up') {
        setSnap(EXPANDED_SNAP_POINT);
      } else if (velocity >= FAST_BOUNDARY_SWIPE_VELOCITY) {
        onOpenChange(false);
      } else if (snapRef.current === EXPANDED_SNAP_POINT) {
        setSnap(PEEK_SNAP_POINT);
      }
    },
    [onOpenChange, setSnap, updateBodyGesture],
  );

  const onHandleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      setSnap(EXPANDED_SNAP_POINT);
    } else if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (snapRef.current === EXPANDED_SNAP_POINT) setSnap(PEEK_SNAP_POINT);
      else onOpenChange(false);
    } else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      setSnap((current) => (current === EXPANDED_SNAP_POINT ? PEEK_SNAP_POINT : EXPANDED_SNAP_POINT));
    }
  };

  const handleOpenChange = (next: boolean) => {
    if (next) {
      handleGestureRef.current = null;
      bodyGestureRef.current = null;
      setSnap(openingSnap);
    } else {
      handleGestureRef.current = null;
      bodyGestureRef.current = null;
      keyboardSessionRef.current = null;
      clearTimer(viewportTimerRef);
      clearTimer(revealTimerRef);
      clearTimer(blurTimerRef);
    }
    onOpenChange(next);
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
          const target = event.target instanceof Element ? event.target : null;
          if (target?.closest('[data-mobile-snap-handle]')) {
            if (event.pointerType === 'mouse' && event.button !== 0) return;
            startHandleGesture(event);
            return;
          }
          if (event.pointerType === 'touch' && bodyGestureRef.current) return;
          startBodyGesture(event.target, getPageX(event), getPageY(event), event.pointerId);
        }}
        onPointerMoveCapture={(event) => {
          if (handleGestureRef.current) {
            updateHandleGesture(event);
            return;
          }
          updateBodyGesture(getPageX(event), getPageY(event), event.pointerId);
        }}
        onPointerUpCapture={(event) => {
          if (handleGestureRef.current) {
            finishHandleGesture(event);
            return;
          }
          finishBodyGesture(getPageX(event), getPageY(event), event.pointerId);
        }}
        onPointerCancelCapture={(event) => {
          if (handleGestureRef.current) {
            finishHandleGesture(event);
            return;
          }
          if (event.pointerType === 'touch') return;
          finishBodyGesture(getPageX(event), getPageY(event), event.pointerId);
        }}
        onTouchStartCapture={(event) => {
          if (bodyGestureRef.current) return;
          const target = event.target instanceof Element ? event.target : null;
          if (target?.closest('[data-mobile-snap-handle]')) return;
          const touch = event.changedTouches[0] ?? event.touches[0];
          if (touch) startBodyGesture(event.target, touch.pageX ?? touch.clientX, touch.pageY ?? touch.clientY, null);
        }}
        onTouchMoveCapture={(event) => {
          const touch = event.changedTouches[0] ?? event.touches[0];
          if (touch) updateBodyGesture(touch.pageX ?? touch.clientX, touch.pageY ?? touch.clientY, null);
        }}
        onTouchEndCapture={(event) => {
          const touch = event.changedTouches[0] ?? event.touches[0];
          finishBodyGesture(touch ? touch.pageX ?? touch.clientX : null, touch ? touch.pageY ?? touch.clientY : null, null);
        }}
        onTouchCancelCapture={() => {
          bodyGestureRef.current = null;
        }}
      >
        <DrawerHandle
          preventCycle
          data-mobile-snap-handle=""
          aria-hidden={false}
          aria-label={snap === EXPANDED_SNAP_POINT ? 'Collapse drawer' : 'Expand drawer'}
          aria-expanded={snap === EXPANDED_SNAP_POINT}
          role="button"
          tabIndex={0}
          onKeyDown={onHandleKeyDown}
          className="relative z-10 h-[max(1.75rem,calc(0.75rem+env(safe-area-inset-top)))] w-full shrink-0 cursor-grab items-center justify-center bg-card pb-1.5 pt-[max(0.375rem,env(safe-area-inset-top))] touch-none"
        >
          <span data-mobile-snap-grip="" className="h-1 w-10 rounded-full bg-muted-foreground/35" aria-hidden="true" />
        </DrawerHandle>
        <div
          data-mobile-snap-scroll=""
          data-vaul-no-drag=""
          className={cn(
            'mobile-snap-scroll min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-[max(1.25rem,env(safe-area-inset-bottom))] pt-2',
            scrollClassName,
          )}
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
