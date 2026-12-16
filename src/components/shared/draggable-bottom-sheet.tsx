'use client';

import * as React from 'react';
import { X } from 'lucide-react';
import {
  Drawer,
  DrawerClose,
  DrawerContent,
  DrawerDescription,
  DrawerHeader,
  DrawerTitle,
} from '@/components/ui/drawer';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

const MINIMUM_HEIGHT_RATIO = 0.4;
const PARTIAL_HEIGHT_RATIO = 0.62;
const FULL_HEIGHT_THRESHOLD_RATIO = 0.85;
const KEYBOARD_OPEN_THRESHOLD = 100;
const KEYBOARD_REVEAL_DELAY = 220;
const BLUR_SETTLE_DELAY = 160;
const MINIMUM_GESTURE_DISTANCE = 24;
const FAST_SWIPE_VELOCITY = 0.7;
const ELASTIC_RESISTANCE = 0.18;
const MAX_ELASTIC_OFFSET = 56;
const SHEET_TRANSITION = 'height 280ms cubic-bezier(0.22, 1, 0.36, 1), top 280ms cubic-bezier(0.22, 1, 0.36, 1), transform 280ms cubic-bezier(0.22, 1, 0.36, 1)';

const FOCUSABLE_CONTROL_SELECTOR = [
  'input:not([type="button"]):not([type="submit"]):not([type="reset"]):not([type="checkbox"]):not([type="radio"]):not([type="file"]):not([type="image"]):not([type="range"]):not([type="color"]):not([type="hidden"])',
  'textarea',
  'select',
  '[contenteditable="true"]',
].join(', ');

type InitialHeight = 'minimum' | 'partial' | 'full';
type GestureDirection = 'up' | 'down';
type GestureSource = 'handle' | 'content';
type Viewport = { height: number; offsetTop: number };
type HeightGesture = {
  source: GestureSource;
  pointerId: number | null;
  touchIdentifier: number | null;
  startX: number;
  startY: number;
  lastX: number;
  lastY: number;
  startedAt: number;
  startHeight: number;
  viewportHeight: number;
  scrollableAncestors: HTMLElement[];
  startedAtTop: boolean;
  startedAtBottom: boolean;
  movedContent: boolean;
  direction: GestureDirection | null;
  boundaryStartY: number | null;
  boundaryStartHeight: number | null;
  boundaryStartedAt: number | null;
  requestedHeight: number;
  controllingSheet: boolean;
  didControlSheet: boolean;
};
type KeyboardSession = {
  restoreHeight: number;
  baselineHeight: number;
  target: HTMLElement;
  keyboardVisible: boolean;
  pendingRestore: boolean;
  restored: boolean;
  revealScheduled: boolean;
};
type TimerRef = { current: number | null };

function getViewport(): Viewport {
  const visualViewport = window.visualViewport;
  return {
    height: Math.max(1, visualViewport?.height ?? window.innerHeight),
    offsetTop: visualViewport?.offsetTop ?? 0,
  };
}

function getScrollableAncestors(target: HTMLElement, sheet: HTMLElement): HTMLElement[] {
  const scrollRegion = target.closest<HTMLElement>('[data-draggable-bottom-sheet-scroll]');
  if (!scrollRegion || !sheet.contains(scrollRegion)) return [];

  const scrollable: HTMLElement[] = [];
  let element: HTMLElement | null = target;
  while (element) {
    const style = window.getComputedStyle(element);
    const overflowY = `${style.overflowY} ${style.overflow}`;
    const scrollClass =
      element.classList.contains('overflow-y-auto') ||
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

function canScrollWithGesture(element: HTMLElement, direction: GestureDirection): boolean {
  const maxScrollTop = Math.max(0, element.scrollHeight - element.clientHeight);
  if (maxScrollTop <= 1) return false;
  // An upward finger drag scrolls content toward its lower boundary, and vice versa.
  return direction === 'up' ? element.scrollTop < maxScrollTop - 1 : element.scrollTop > 1;
}

function isKeyboardControl(element: Element | null): element is HTMLElement {
  return element instanceof HTMLElement && element.matches(FOCUSABLE_CONTROL_SELECTOR);
}

function findTouch(event: TouchEvent, identifier: number | null): Touch | null {
  const changed = Array.from(event.changedTouches);
  const active = Array.from(event.touches);
  const touches = [...changed, ...active];
  return touches.find((touch) => identifier === null || touch.identifier === identifier) ?? null;
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.min(maximum, Math.max(minimum, value));
}

/**
 * A reusable mobile Draggable Bottom Sheet with a fixed handle and one scrollable
 * content region. Slow releases preserve their exact height between 40% and 85%;
 * only the upper and lower thresholds have special settling behavior.
 */
export function DraggableBottomSheet({
  open,
  onOpenChange,
  title,
  description,
  initialHeight = 'partial',
  children,
  className,
  scrollClassName,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: React.ReactNode;
  description?: React.ReactNode;
  initialHeight?: InitialHeight;
  children: React.ReactNode;
  className?: string;
  scrollClassName?: string;
}) {
  const initialRatio = initialHeight === 'full'
    ? 1
    : initialHeight === 'minimum'
      ? MINIMUM_HEIGHT_RATIO
      : PARTIAL_HEIGHT_RATIO;
  const [isExpanded, setIsExpanded] = React.useState(initialRatio >= FULL_HEIGHT_THRESHOLD_RATIO);
  const [sheetElement, setSheetElement] = React.useState<HTMLDivElement | null>(null);
  const drawerRef = React.useRef<HTMLDivElement>(null);
  const heightRef = React.useRef(0);
  const heightRatioRef = React.useRef(initialRatio);
  const baselineViewportHeightRef = React.useRef(0);
  const gestureRef = React.useRef<HeightGesture | null>(null);
  const keyboardSessionRef = React.useRef<KeyboardSession | null>(null);
  const revealTimerRef = React.useRef<number | null>(null);
  const blurTimerRef = React.useRef<number | null>(null);
  const transitionTimerRef = React.useRef<number | null>(null);
  const clickResetTimerRef = React.useRef<number | null>(null);
  const suppressHandleClickRef = React.useRef(false);

  const attachSheet = React.useCallback((element: HTMLDivElement | null) => {
    drawerRef.current = element;
    setSheetElement(element);
    if (!element || !open) return;
    const viewport = getViewport();
    const openingHeight = viewport.height * initialRatio;
    baselineViewportHeightRef.current = Math.max(window.innerHeight, viewport.height);
    heightRef.current = openingHeight;
    element.style.height = `${openingHeight}px`;
    element.style.maxHeight = `${viewport.height}px`;
    element.style.top = 'auto';
    element.style.bottom = '0px';
    element.style.transform = 'translate3d(0, 0, 0)';
    element.style.transition = 'none';
    window.requestAnimationFrame(() => {
      if (drawerRef.current === element) element.style.transition = SHEET_TRANSITION;
    });
  }, [initialRatio, open]);

  const clearTimer = React.useCallback((timer: TimerRef) => {
    if (timer.current !== null) {
      window.clearTimeout(timer.current);
      timer.current = null;
    }
  }, []);

  const writeHeight = React.useCallback((
    height: number,
    options: { top?: number | null; transition?: string; transform?: string } = {},
  ) => {
    const sheet = drawerRef.current;
    heightRef.current = height;
    if (!sheet) return;

    sheet.style.height = `${height}px`;
    sheet.style.maxHeight = `${getViewport().height}px`;
    if (options.top === null) {
      sheet.style.top = 'auto';
      sheet.style.bottom = '0px';
    } else if (typeof options.top === 'number') {
      sheet.style.top = `${options.top}px`;
      sheet.style.bottom = 'auto';
    }
    if (options.transition !== undefined) sheet.style.transition = options.transition;
    if (options.transform !== undefined) sheet.style.transform = options.transform;
  }, []);

  const scheduleBaseTransition = React.useCallback(() => {
    const sheet = drawerRef.current;
    if (sheet) sheet.style.transition = SHEET_TRANSITION;
  }, []);

  const settleHeight = React.useCallback((
    height: number,
    options: { animate?: boolean; top?: number | null; updateRatio?: boolean } = {},
  ) => {
    const viewport = getViewport();
    const targetHeight = clamp(height, viewport.height * MINIMUM_HEIGHT_RATIO, viewport.height);
    clearTimer(transitionTimerRef);
    writeHeight(targetHeight, {
      top: options.top ?? null,
      transition: options.animate === false ? 'none' : SHEET_TRANSITION,
      transform: 'translate3d(0, 0, 0)',
    });
    if (options.updateRatio !== false) heightRatioRef.current = targetHeight / viewport.height;
    setIsExpanded(targetHeight >= viewport.height * FULL_HEIGHT_THRESHOLD_RATIO);

    if (options.animate === false) {
      window.requestAnimationFrame(scheduleBaseTransition);
    } else {
      transitionTimerRef.current = window.setTimeout(() => {
        transitionTimerRef.current = null;
        if (drawerRef.current && !gestureRef.current) drawerRef.current.style.transform = '';
      }, 320);
    }
  }, [clearTimer, scheduleBaseTransition, writeHeight]);

  const restoreKeyboardHeight = React.useCallback((endSession: boolean) => {
    const session = keyboardSessionRef.current;
    if (!session) return;

    if (!session.restored) {
      settleHeight(session.restoreHeight, { animate: true, top: null });
      session.restored = true;
    }
    session.keyboardVisible = false;
    session.pendingRestore = false;
    clearTimer(revealTimerRef);
    if (endSession) keyboardSessionRef.current = null;
  }, [clearTimer, settleHeight]);

  const revealFocusedControl = React.useCallback((target: HTMLElement) => {
    if (!target.isConnected) return;

    const viewport = getViewport();
    const visibleTop = viewport.offsetTop;
    const visibleBottom = visibleTop + viewport.height;
    const scrollRegion = target.closest<HTMLElement>('[data-draggable-bottom-sheet-scroll]');
    const regionBounds = scrollRegion?.getBoundingClientRect();
    const bounds = target.getBoundingClientRect();
    const safeTop = Math.max(visibleTop, regionBounds?.top ?? visibleTop) + 12;
    const safeBottom = Math.min(visibleBottom, regionBounds?.bottom ?? visibleBottom) - 16;

    if (bounds.top < safeTop || bounds.bottom > safeBottom) {
      target.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' });
    }
  }, []);

  const scheduleFocusedReveal = React.useCallback((target: HTMLElement) => {
    const session = keyboardSessionRef.current;
    if (!session || session.revealScheduled) return;
    session.revealScheduled = true;
    clearTimer(revealTimerRef);
    revealTimerRef.current = window.setTimeout(() => {
      revealTimerRef.current = null;
      if (open && target.isConnected && keyboardSessionRef.current) revealFocusedControl(target);
    }, KEYBOARD_REVEAL_DELAY);
  }, [clearTimer, open, revealFocusedControl]);

  const updateViewport = React.useCallback(() => {
    const viewport = getViewport();
    const session = keyboardSessionRef.current;
    if (!session) {
      baselineViewportHeightRef.current = Math.max(window.innerHeight, viewport.height);
      if (!gestureRef.current && open) {
        const adjustedHeight = clamp(
          viewport.height * heightRatioRef.current,
          viewport.height * MINIMUM_HEIGHT_RATIO,
          viewport.height,
        );
        writeHeight(adjustedHeight, { top: null, transition: 'none', transform: 'translate3d(0, 0, 0)' });
        setIsExpanded(adjustedHeight >= viewport.height * FULL_HEIGHT_THRESHOLD_RATIO);
        window.requestAnimationFrame(scheduleBaseTransition);
      }
      return;
    }

    const keyboardIsVisible = session.baselineHeight - viewport.height > KEYBOARD_OPEN_THRESHOLD;
    if (keyboardIsVisible) {
      session.keyboardVisible = true;
      session.restored = false;
      if (!gestureRef.current) {
        writeHeight(viewport.height, {
          top: viewport.offsetTop,
          transition: 'none',
          transform: 'translate3d(0, 0, 0)',
        });
        setIsExpanded(true);
      }
      if (isKeyboardControl(document.activeElement)) scheduleFocusedReveal(session.target);
      return;
    }

    if (session.keyboardVisible || session.pendingRestore) {
      if (gestureRef.current?.didControlSheet) {
        session.pendingRestore = true;
        return;
      }
      restoreKeyboardHeight(session.pendingRestore);
      return;
    }

    if (!session.restored && isKeyboardControl(document.activeElement)) {
      // A focused field expands the sheet even on devices with a hardware keyboard.
      writeHeight(viewport.height, {
        top: viewport.offsetTop,
        transition: 'none',
        transform: 'translate3d(0, 0, 0)',
      });
      setIsExpanded(true);
      scheduleFocusedReveal(session.target);
    }
  }, [open, restoreKeyboardHeight, scheduleBaseTransition, scheduleFocusedReveal, writeHeight]);

  const startGesture = React.useCallback((
    target: EventTarget | null,
    x: number,
    y: number,
    pointerId: number | null,
    touchIdentifier: number | null = null,
  ) => {
    const element = target instanceof HTMLElement
      ? target
      : target instanceof Element
        ? target.parentElement
        : null;
    const sheet = element?.closest<HTMLElement>('[data-draggable-bottom-sheet]');
    if (!element || !sheet || sheet !== drawerRef.current) {
      gestureRef.current = null;
      return;
    }

    const source: GestureSource = element.closest('[data-draggable-bottom-sheet-handle]') ? 'handle' : 'content';
    const scrollableAncestors = source === 'content' ? getScrollableAncestors(element, sheet) : [];
    const startedAtTop = !scrollableAncestors.some((ancestor) => canScrollWithGesture(ancestor, 'down'));
    const startedAtBottom = !scrollableAncestors.some((ancestor) => canScrollWithGesture(ancestor, 'up'));
    const viewport = getViewport();
    const startHeight = heightRef.current || sheet.getBoundingClientRect().height || viewport.height * initialRatio;

    clearTimer(transitionTimerRef);
    sheet.style.transition = 'none';
    gestureRef.current = {
      source,
      pointerId,
      touchIdentifier,
      startX: x,
      startY: y,
      lastX: x,
      lastY: y,
      startedAt: Date.now(),
      startHeight,
      viewportHeight: viewport.height,
      scrollableAncestors,
      startedAtTop,
      startedAtBottom,
      movedContent: false,
      direction: null,
      boundaryStartY: null,
      boundaryStartHeight: null,
      boundaryStartedAt: null,
      requestedHeight: startHeight,
      controllingSheet: false,
      didControlSheet: false,
    };
  }, [clearTimer, initialRatio]);

  const applyGestureHeight = React.useCallback((gesture: HeightGesture, baseHeight: number, baseY: number, y: number) => {
    const delta = baseY - y;
    const requestedHeight = baseHeight + delta;
    const minimum = gesture.viewportHeight * MINIMUM_HEIGHT_RATIO;
    const maximum = gesture.viewportHeight;
    const visibleHeight = clamp(requestedHeight, minimum, maximum);
    const elasticOverflow = requestedHeight < minimum
      ? Math.min(MAX_ELASTIC_OFFSET, (minimum - requestedHeight) * ELASTIC_RESISTANCE)
      : requestedHeight > maximum
        ? -Math.min(MAX_ELASTIC_OFFSET, (requestedHeight - maximum) * ELASTIC_RESISTANCE)
        : 0;
    const sheet = drawerRef.current;

    gesture.requestedHeight = requestedHeight;
    gesture.controllingSheet = true;
    gesture.didControlSheet = true;
    heightRef.current = visibleHeight;
    heightRatioRef.current = visibleHeight / gesture.viewportHeight;
    if (sheet) {
      sheet.classList.add('draggable-bottom-sheet-dragging');
      sheet.style.transition = 'none';
      sheet.style.height = `${visibleHeight}px`;
      sheet.style.transform = `translate3d(0, ${elasticOverflow}px, 0)`;
    }
  }, []);

  const updateGesture = React.useCallback((x: number, y: number, pointerId: number | null): boolean => {
    const gesture = gestureRef.current;
    if (!gesture || (pointerId !== null && gesture.pointerId !== null && gesture.pointerId !== pointerId)) return false;

    const distanceFromStartX = x - gesture.startX;
    const distanceFromStartY = y - gesture.startY;
    if (Math.abs(distanceFromStartX) > Math.abs(distanceFromStartY) && Math.abs(distanceFromStartX) > 8) {
      if (gesture.controllingSheet && drawerRef.current) {
        drawerRef.current.style.transform = 'translate3d(0, 0, 0)';
      }
      gesture.controllingSheet = false;
      gesture.direction = null;
      gesture.boundaryStartY = null;
      gesture.boundaryStartHeight = null;
      gesture.boundaryStartedAt = null;
      gesture.lastX = x;
      gesture.lastY = y;
      if (gesture.source === 'content') gesture.movedContent = true;
      return false;
    }

    const directionDistanceY = gesture.source === 'content' ? y - gesture.lastY : distanceFromStartY;
    if (Math.abs(directionDistanceY) < 8) {
      gesture.lastX = x;
      if (gesture.source === 'handle') gesture.lastY = y;
      return false;
    }

    if (gesture.source === 'handle' && Math.abs(distanceFromStartY) >= 8) {
      suppressHandleClickRef.current = true;
    }

    const direction: GestureDirection = directionDistanceY < 0 ? 'up' : 'down';
    if (gesture.source === 'content') {
      const canContentScroll = gesture.scrollableAncestors.some((ancestor) => canScrollWithGesture(ancestor, direction));
      if (canContentScroll) {
        if (gesture.controllingSheet && drawerRef.current) {
          drawerRef.current.style.transform = 'translate3d(0, 0, 0)';
        }
        gesture.controllingSheet = false;
        gesture.direction = null;
        gesture.boundaryStartY = null;
        gesture.boundaryStartHeight = null;
        gesture.boundaryStartedAt = null;
        gesture.movedContent = true;
        gesture.lastX = x;
        gesture.lastY = y;
        return false;
      }
    }

    if (gesture.direction !== direction || gesture.boundaryStartY === null || gesture.boundaryStartHeight === null) {
      const beganAtBoundary = direction === 'up' ? gesture.startedAtBottom : gesture.startedAtTop;
      const canUseOriginalStart =
        gesture.source === 'content' &&
        !gesture.movedContent &&
        !gesture.didControlSheet &&
        beganAtBoundary;
      gesture.boundaryStartY = canUseOriginalStart ? gesture.startY : gesture.lastY;
      gesture.boundaryStartHeight = canUseOriginalStart ? gesture.startHeight : heightRef.current;
      gesture.boundaryStartedAt = canUseOriginalStart ? gesture.startedAt : Date.now();
    }

    gesture.direction = direction;
    applyGestureHeight(gesture, gesture.boundaryStartHeight, gesture.boundaryStartY, y);
    gesture.lastX = x;
    gesture.lastY = y;
    return true;
  }, [applyGestureHeight]);

  const finishGesture = React.useCallback((x: number | null, y: number | null, pointerId: number | null) => {
    const gesture = gestureRef.current;
    if (!gesture || (pointerId !== null && gesture.pointerId !== null && gesture.pointerId !== pointerId)) return;
    if (x !== null && y !== null) updateGesture(x, y, pointerId);

    gestureRef.current = null;
    const sheet = drawerRef.current;
    sheet?.classList.remove('draggable-bottom-sheet-dragging');
    if (suppressHandleClickRef.current) {
      clearTimer(clickResetTimerRef);
      clickResetTimerRef.current = window.setTimeout(() => {
        clickResetTimerRef.current = null;
        suppressHandleClickRef.current = false;
      }, 250);
    }

    if (!gesture.didControlSheet) return;
    if (!gesture.controllingSheet) {
      settleHeight(heightRef.current, { animate: true });
      return;
    }

    const viewportHeight = gesture.viewportHeight;
    const minimum = viewportHeight * MINIMUM_HEIGHT_RATIO;
    const elapsed = Math.max(1, Date.now() - (gesture.boundaryStartedAt ?? gesture.startedAt));
    const movement = Math.abs((y ?? gesture.lastY) - (gesture.boundaryStartY ?? gesture.startY));
    const velocity = movement / elapsed;
    const isFastSwipe = movement >= MINIMUM_GESTURE_DISTANCE && velocity >= FAST_SWIPE_VELOCITY;
    const direction = gesture.direction;

    if (direction === 'down' && (isFastSwipe || gesture.requestedHeight < minimum)) {
      if (sheet) sheet.style.transform = '';
      onOpenChange(false);
      return;
    }

    if (direction === 'up' && isFastSwipe) {
      settleHeight(getViewport().height, { animate: true, top: null });
      return;
    }

    if (gesture.requestedHeight > viewportHeight * FULL_HEIGHT_THRESHOLD_RATIO) {
      settleHeight(getViewport().height, { animate: true, top: null });
      return;
    }

    settleHeight(gesture.requestedHeight, { animate: true, top: null });
  }, [clearTimer, onOpenChange, settleHeight, updateGesture]);

  const scheduleHandleClickReset = React.useCallback(() => {
    clearTimer(clickResetTimerRef);
    clickResetTimerRef.current = window.setTimeout(() => {
      clickResetTimerRef.current = null;
      suppressHandleClickRef.current = false;
    }, 250);
  }, [clearTimer]);

  const handleHandleClick = React.useCallback(() => {
    if (suppressHandleClickRef.current) {
      scheduleHandleClickReset();
      return;
    }
    const viewport = getViewport();
    if (isExpanded) {
      settleHeight(viewport.height * MINIMUM_HEIGHT_RATIO, { animate: true, top: null });
    } else {
      settleHeight(viewport.height, { animate: true, top: null });
    }
  }, [isExpanded, scheduleHandleClickReset, settleHeight]);

  const onHandleKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>) => {
    const viewport = getViewport();
    if (event.key === 'ArrowUp' || event.key === 'End') {
      event.preventDefault();
      settleHeight(viewport.height, { animate: true, top: null });
    } else if (event.key === 'ArrowDown' || event.key === 'Home') {
      event.preventDefault();
      if (isExpanded) settleHeight(viewport.height * MINIMUM_HEIGHT_RATIO, { animate: true, top: null });
      else onOpenChange(false);
    }
  };

  const handleOpenChange = (next: boolean) => {
    if (!next) {
      gestureRef.current = null;
      keyboardSessionRef.current = null;
      clearTimer(revealTimerRef);
      clearTimer(blurTimerRef);
      clearTimer(transitionTimerRef);
      clearTimer(clickResetTimerRef);
      suppressHandleClickRef.current = false;
      if (drawerRef.current) {
        drawerRef.current.classList.remove('draggable-bottom-sheet-dragging');
        drawerRef.current.style.transform = '';
      }
    }
    onOpenChange(next);
  };

  React.useEffect(() => {
    if (!open) {
      gestureRef.current = null;
      keyboardSessionRef.current = null;
      clearTimer(revealTimerRef);
      clearTimer(blurTimerRef);
      clearTimer(transitionTimerRef);
      clearTimer(clickResetTimerRef);
      return;
    }

    const viewport = getViewport();
    baselineViewportHeightRef.current = Math.max(window.innerHeight, viewport.height);
    heightRatioRef.current = initialRatio;
    const openingHeight = viewport.height * initialRatio;
    writeHeight(openingHeight, {
      top: null,
      transition: 'none',
      transform: 'translate3d(0, 0, 0)',
    });
    setIsExpanded(initialRatio >= FULL_HEIGHT_THRESHOLD_RATIO);
    window.requestAnimationFrame(scheduleBaseTransition);

    const onViewportResize = () => updateViewport();
    const onDocumentFocus = (event: FocusEvent) => {
      const target = event.target;
      if (
        !(target instanceof Element) ||
        !isKeyboardControl(target) ||
        !target.closest('[data-draggable-bottom-sheet]')
      ) return;

      let session = keyboardSessionRef.current;
      const currentViewport = getViewport();
      if (!session) {
        const currentHeight = heightRef.current || drawerRef.current?.getBoundingClientRect().height || openingHeight;
        session = {
          restoreHeight: currentHeight,
          baselineHeight: Math.max(baselineViewportHeightRef.current, window.innerHeight, currentViewport.height),
          target,
          keyboardVisible: false,
          pendingRestore: false,
          restored: false,
          revealScheduled: false,
        };
        keyboardSessionRef.current = session;
      } else {
        session.target = target;
        session.pendingRestore = false;
        session.restored = false;
        session.revealScheduled = false;
      }

      session.keyboardVisible = session.baselineHeight - currentViewport.height > KEYBOARD_OPEN_THRESHOLD;
      writeHeight(currentViewport.height, {
        top: currentViewport.offsetTop,
        transition: 'none',
        transform: 'translate3d(0, 0, 0)',
      });
      setIsExpanded(true);
      scheduleFocusedReveal(target);
    };

    const onDocumentBlur = () => {
      clearTimer(blurTimerRef);
      blurTimerRef.current = window.setTimeout(() => {
        blurTimerRef.current = null;
        const active = document.activeElement;
        if (isKeyboardControl(active) && active.closest('[data-draggable-bottom-sheet]')) return;

        const session = keyboardSessionRef.current;
        if (!session) return;
        if (gestureRef.current?.didControlSheet) {
          session.pendingRestore = true;
          return;
        }
        const currentViewport = getViewport();
        const keyboardStillVisible = session.baselineHeight - currentViewport.height > KEYBOARD_OPEN_THRESHOLD;
        if (keyboardStillVisible) {
          session.pendingRestore = true;
          return;
        }
        restoreKeyboardHeight(true);
      }, BLUR_SETTLE_DELAY);
    };

    const touchStart = (event: TouchEvent) => {
      if (event.touches.length > 1) {
        gestureRef.current = null;
        return;
      }
      const touch = event.changedTouches[0] ?? event.touches[0];
      if (!touch) return;
      const currentGesture = gestureRef.current;
      if (currentGesture) {
        currentGesture.pointerId = null;
        currentGesture.touchIdentifier = touch.identifier;
      } else {
        startGesture(event.target, touch.pageX ?? touch.clientX, touch.pageY ?? touch.clientY, null, touch.identifier);
      }
    };

    const touchMove = (event: TouchEvent) => {
      const gesture = gestureRef.current;
      if (!gesture) return;
      const touch = findTouch(event, gesture.touchIdentifier);
      if (!touch) return;
      const shouldPreventDefault = updateGesture(touch.pageX ?? touch.clientX, touch.pageY ?? touch.clientY, null);
      if (shouldPreventDefault && event.cancelable) event.preventDefault();
    };

    const touchEnd = (event: TouchEvent) => {
      const gesture = gestureRef.current;
      if (!gesture) return;
      const touch = findTouch(event, gesture.touchIdentifier);
      if (event.type === 'touchend' && event.touches.length > 0 && touch) return;
      finishGesture(
        touch ? touch.pageX ?? touch.clientX : null,
        touch ? touch.pageY ?? touch.clientY : null,
        null,
      );
    };

    const touchCancel = () => {
      const gesture = gestureRef.current;
      gestureRef.current = null;
      drawerRef.current?.classList.remove('draggable-bottom-sheet-dragging');
      if (gesture?.didControlSheet) settleHeight(heightRef.current, { animate: true });
    };

    const sheet = sheetElement ?? drawerRef.current;
    sheet?.addEventListener('touchstart', touchStart, { capture: true, passive: true });
    sheet?.addEventListener('touchmove', touchMove, { capture: true, passive: false });
    sheet?.addEventListener('touchend', touchEnd, { capture: true, passive: true });
    sheet?.addEventListener('touchcancel', touchCancel, { capture: true, passive: true });
    document.addEventListener('focusin', onDocumentFocus, true);
    document.addEventListener('focusout', onDocumentBlur, true);
    window.addEventListener('resize', onViewportResize);
    window.visualViewport?.addEventListener('resize', onViewportResize);
    window.visualViewport?.addEventListener('scroll', onViewportResize);

    return () => {
      sheet?.removeEventListener('touchstart', touchStart, true);
      sheet?.removeEventListener('touchmove', touchMove, true);
      sheet?.removeEventListener('touchend', touchEnd, true);
      sheet?.removeEventListener('touchcancel', touchCancel, true);
      document.removeEventListener('focusin', onDocumentFocus, true);
      document.removeEventListener('focusout', onDocumentBlur, true);
      window.removeEventListener('resize', onViewportResize);
      window.visualViewport?.removeEventListener('resize', onViewportResize);
      window.visualViewport?.removeEventListener('scroll', onViewportResize);
      clearTimer(revealTimerRef);
      clearTimer(blurTimerRef);
    };
  }, [
    clearTimer,
    finishGesture,
    initialRatio,
    open,
    restoreKeyboardHeight,
    scheduleBaseTransition,
    scheduleFocusedReveal,
    settleHeight,
    sheetElement,
    startGesture,
    updateGesture,
    updateViewport,
    writeHeight,
  ]);

  return (
    <Drawer
      open={open}
      onOpenChange={handleOpenChange}
      fixed
      handleOnly
      autoFocus
      repositionInputs={false}
    >
      <DrawerContent
        ref={attachSheet}
        showHandle={false}
        data-draggable-bottom-sheet=""
        className={cn(
          'mt-0 flex w-full flex-col gap-0 overflow-hidden rounded-t-3xl border-x-0 border-b-0 p-0 transition-[height,top,transform] duration-300 ease-out',
          className,
        )}
        style={{
          height: initialHeight === 'full' ? '100dvh' : initialHeight === 'minimum' ? '40dvh' : '62dvh',
          maxHeight: '100dvh',
          touchAction: 'pan-y',
        }}
        onPointerDownCapture={(event) => {
          const target = event.target instanceof Element ? event.target : null;
          if (target?.closest('[data-draggable-bottom-sheet-handle]')) {
            if (event.pointerType === 'mouse' && event.button !== 0) return;
            startGesture(event.target, event.pageX || event.clientX, event.pageY || event.clientY, event.pointerId);
            try {
              event.currentTarget.setPointerCapture(event.pointerId);
            } catch {
              // Pointer capture is not available in every test environment.
            }
            event.stopPropagation();
            return;
          }
          startGesture(event.target, event.pageX || event.clientX, event.pageY || event.clientY, event.pointerId);
          try {
            event.currentTarget.setPointerCapture(event.pointerId);
          } catch {
            // Pointer capture is not available in every test environment.
          }
        }}
        onPointerMoveCapture={(event) => {
          const gesture = gestureRef.current;
          if (!gesture) return;
          const isSheetGesture = updateGesture(event.pageX || event.clientX, event.pageY || event.clientY, event.pointerId);
          if (isSheetGesture) {
            event.preventDefault();
            if (gesture.source === 'handle') event.stopPropagation();
          }
        }}
        onPointerUpCapture={(event) => {
          if (gestureRef.current?.source === 'handle') event.stopPropagation();
          finishGesture(event.pageX || event.clientX, event.pageY || event.clientY, event.pointerId);
        }}
        onPointerCancelCapture={(event) => {
          const gesture = gestureRef.current;
          if (!gesture) return;
          if (event.pointerType === 'touch') {
            gesture.pointerId = null;
            return;
          }
          finishGesture(event.pageX || event.clientX, event.pageY || event.clientY, event.pointerId);
        }}
      >
        <button
          type="button"
          data-draggable-bottom-sheet-handle=""
          aria-label={isExpanded ? 'Collapse bottom sheet' : 'Expand bottom sheet'}
          aria-expanded={isExpanded}
          onClick={handleHandleClick}
          onKeyDown={onHandleKeyDown}
          className="relative z-10 flex h-[max(2.5rem,calc(1rem+env(safe-area-inset-top)))] w-full shrink-0 items-center justify-center border-0 bg-transparent p-0 pt-[max(0.5rem,env(safe-area-inset-top))] pb-2 text-transparent shadow-none outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring touch-none"
          style={{ touchAction: 'none' }}
        >
          <span className="h-1 w-10 rounded-full bg-muted-foreground/35" aria-hidden="true" />
        </button>
        <div
          data-draggable-bottom-sheet-scroll=""
          className={cn(
            'draggable-bottom-sheet-scroll min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-[max(1.25rem,env(safe-area-inset-bottom))] pt-2',
            scrollClassName,
          )}
        >
          <div className="mb-4 flex items-start justify-between gap-3 border-b border-border/80 pb-3">
            <DrawerHeader className="min-w-0 flex-1 gap-1 p-0 text-left">
              <DrawerTitle>{title}</DrawerTitle>
              {description ? <DrawerDescription>{description}</DrawerDescription> : null}
            </DrawerHeader>
            <DrawerClose asChild>
              <Button type="button" size="icon" variant="ghost" aria-label="Close bottom sheet" className="-mr-2 -mt-1 shrink-0">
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
