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

const MIN_DEFAULT_HEIGHT = 0.4;
const MAX_DEFAULT_HEIGHT = 0.8;
const KEYBOARD_OPEN_THRESHOLD = 100;
const KEYBOARD_REVEAL_DELAY = 180;
const BLUR_SETTLE_DELAY = 120;
const DRAG_START_THRESHOLD = 8;
const MIN_FAST_SWIPE_DISTANCE = 32;
const FAST_SWIPE_VELOCITY = 0.8;
const SHEET_TRANSITION = 'height 280ms cubic-bezier(0.22, 1, 0.36, 1), transform 280ms cubic-bezier(0.22, 1, 0.36, 1)';

const FOCUSABLE_CONTROL_SELECTOR = [
  'input:not([type="button"]):not([type="submit"]):not([type="reset"]):not([type="checkbox"]):not([type="radio"]):not([type="file"]):not([type="image"]):not([type="range"]):not([type="color"]):not([type="hidden"])',
  'textarea',
  'select',
  '[contenteditable="true"]',
].join(', ');

type SheetMode = 'default' | 'full';
type Viewport = { layoutHeight: number; height: number; offsetTop: number };
type SheetGesture = {
  pointerId: number;
  startX: number;
  startY: number;
  startedAt: number;
  startMode: SheetMode;
  viewportHeight: number;
  moved: boolean;
  cancelled: boolean;
  dismissedKeyboard: boolean;
};
type KeyboardSession = {
  target: HTMLElement;
  baselineHeight: number;
  restoreMode: SheetMode;
  keyboardVisible: boolean;
  pendingBlur: boolean;
  dismissToDefault: boolean;
  revealScheduled: boolean;
};

function getViewport(): Viewport {
  const visualViewport = window.visualViewport;
  const layoutHeight = Math.max(1, window.innerHeight || visualViewport?.height || 1);
  return {
    layoutHeight,
    height: Math.max(1, visualViewport?.height ?? layoutHeight),
    // offsetTop is used ONLY to measure which part of the sheet is visible
    // above the keyboard (reveal bounds) — never to position the sheet.
    offsetTop: visualViewport?.offsetTop ?? 0,
  };
}

/** Pixels of the layout viewport currently covered by the on-screen keyboard. */
function keyboardOverlapOf(viewport: Viewport): number {
  return Math.max(0, viewport.layoutHeight - viewport.height);
}

function isKeyboardControl(element: Element | null): element is HTMLElement {
  return element instanceof HTMLElement && element.matches(FOCUSABLE_CONTROL_SELECTOR);
}

/**
 * Resolves the sheet's configured default height.
 *
 * A misconfigured height used to throw during render, which blanked entire
 * pages on mobile (the sheet renders even while closed) whenever any dialog
 * instance passed a ratio outside the supported range. Configuration errors
 * must never take a page down: clamp into the supported range instead and
 * warn in development so the call site gets corrected.
 */
export function resolveDefaultHeight(defaultHeight: number): number {
  if (!Number.isFinite(defaultHeight)) return MAX_DEFAULT_HEIGHT;
  if (defaultHeight < MIN_DEFAULT_HEIGHT || defaultHeight > MAX_DEFAULT_HEIGHT) {
    if (process.env.NODE_ENV !== 'production') {
      console.warn(
        `DraggableBottomSheet defaultHeight ${defaultHeight} is outside ${MIN_DEFAULT_HEIGHT}–${MAX_DEFAULT_HEIGHT}; clamping.`,
      );
    }
    return Math.min(MAX_DEFAULT_HEIGHT, Math.max(MIN_DEFAULT_HEIGHT, defaultHeight));
  }
  return defaultHeight;
}

/**
 * Opt-in resting height of 'full' mode as a fraction of the viewport. The
 * default (1) keeps full mode at the full layout viewport height; values
 * below 1 let ONE sheet stop just short of full-screen (e.g. 0.96) so the
 * page beneath stays visibly anchored. Misconfiguration is clamped, never
 * thrown (same policy as `resolveDefaultHeight`).
 */
export function resolveFullHeightRatio(fullHeightRatio: number): number {
  if (!Number.isFinite(fullHeightRatio)) return 1;
  if (fullHeightRatio < 0.5 || fullHeightRatio > 1) {
    if (process.env.NODE_ENV !== 'production') {
      console.warn(
        `DraggableBottomSheet fullHeightRatio ${fullHeightRatio} is outside 0.5–1; clamping.`,
      );
    }
    return Math.min(1, Math.max(0.5, fullHeightRatio));
  }
  return fullHeightRatio;
}

/**
 * A reusable mobile Draggable Bottom Sheet with exactly three resting states:
 * a manually configured default height, full viewport height, and hidden.
 * Only the fixed handle resizes the sheet; content below it scrolls independently.
 */
export function DraggableBottomSheet({
  open,
  onOpenChange,
  title,
  description,
  defaultHeight,
  defaultMode = 'default',
  children,
  className,
  scrollClassName,
  fullHeightRatio = 1,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: React.ReactNode;
  description?: React.ReactNode;
  /** Manually configured viewport-height ratio for this sheet (0.4 through 0.8). */
  defaultHeight: number;
  /**
   * Resting mode the sheet opens in. Sheets whose purpose is a full-height
   * surface (e.g. global search) open at 'full' and still collapse to
   * `defaultHeight` when the handle is dragged/tapped down.
   */
  defaultMode?: SheetMode;
  children: React.ReactNode;
  className?: string;
  scrollClassName?: string;
  /**
   * Resting height of 'full' mode as a viewport fraction (0.5–1, default 1).
   * Opt in per sheet (e.g. 0.96) to stop just short of the full viewport;
   * every other sheet keeps its existing full-screen behavior.
   */
  fullHeightRatio?: number;
}) {
  const defaultHeightRatio = resolveDefaultHeight(defaultHeight);
  const fullRatio = resolveFullHeightRatio(fullHeightRatio);
  const [mode, setMode] = React.useState<SheetMode>(defaultMode);
  const [sheetElement, setSheetElement] = React.useState<HTMLDivElement | null>(null);
  const sheetRef = React.useRef<HTMLDivElement>(null);
  const modeRef = React.useRef<SheetMode>(defaultMode);
  const heightRef = React.useRef(0);
  const gestureRef = React.useRef<SheetGesture | null>(null);
  const keyboardSessionRef = React.useRef<KeyboardSession | null>(null);
  const revealTimerRef = React.useRef<number | null>(null);
  const blurTimerRef = React.useRef<number | null>(null);

  const clearTimer = React.useCallback((timer: React.MutableRefObject<number | null>) => {
    if (timer.current !== null) {
      window.clearTimeout(timer.current);
      timer.current = null;
    }
  }, []);

  /**
   * Resting height for a mode, grown by the keyboard overlap while the
   * keyboard is open. The sheet stays anchored to the bottom of the LAYOUT
   * viewport at all times, so added height lifts only the top edge; when
   * the keyboard closes the overlap returns to 0 and the height transition
   * settles the sheet back to its mode height.
   */
  const heightForMode = React.useCallback((nextMode: SheetMode, viewport: Viewport, overlap = 0) => {
    const base = nextMode === 'full' ? viewport.layoutHeight * fullRatio : viewport.layoutHeight * defaultHeightRatio;
    return Math.min(viewport.layoutHeight, base + overlap);
  }, [defaultHeightRatio, fullRatio]);

  const writeHeight = React.useCallback((
    height: number,
    viewport: Viewport,
    options: { transition: string; transform?: string },
  ) => {
    const sheet = sheetRef.current;
    heightRef.current = height;
    if (!sheet) return;

    sheet.style.height = `${height}px`;
    sheet.style.maxHeight = `${viewport.layoutHeight}px`;
    sheet.style.transition = options.transition;
    sheet.style.transform = options.transform ?? 'translate3d(0, 0, 0)';
    sheet.style.top = 'auto';
    sheet.style.bottom = '0px';
  }, []);

  const setSheetMode = React.useCallback((
    nextMode: SheetMode,
    options: { animate?: boolean; viewport?: Viewport; keyboardOverlap?: number } = {},
  ) => {
    const viewport = options.viewport ?? getViewport();
    const height = heightForMode(nextMode, viewport, options.keyboardOverlap ?? 0);
    modeRef.current = nextMode;
    setMode(nextMode);
    writeHeight(height, viewport, {
      transition: options.animate === false ? 'none' : SHEET_TRANSITION,
      transform: 'translate3d(0, 0, 0)',
    });
    if (options.animate === false) {
      window.requestAnimationFrame(() => {
        if (sheetRef.current) sheetRef.current.style.transition = SHEET_TRANSITION;
      });
    }
  }, [heightForMode, writeHeight]);

  const attachSheet = React.useCallback((element: HTMLDivElement | null) => {
    sheetRef.current = element;
    setSheetElement(element);
    if (!element || !open) return;
    const viewport = getViewport();
    const height = heightForMode(defaultMode, viewport);
    modeRef.current = defaultMode;
    heightRef.current = height;
    element.style.height = `${height}px`;
    element.style.maxHeight = `${viewport.layoutHeight}px`;
    element.style.top = 'auto';
    element.style.bottom = '0px';
    element.style.transform = 'translate3d(0, 0, 0)';
    element.style.transition = 'none';
    window.requestAnimationFrame(() => {
      if (sheetRef.current === element) element.style.transition = SHEET_TRANSITION;
    });
  }, [defaultMode, heightForMode, open]);

  const revealFocusedControl = React.useCallback((target: HTMLElement) => {
    if (!target.isConnected || typeof target.scrollIntoView !== 'function') return;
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

  const restoreKeyboardSession = React.useCallback((session: KeyboardSession, viewport = getViewport()) => {
    const restoreMode = session.dismissToDefault ? 'default' : session.restoreMode;
    if (keyboardSessionRef.current === session) keyboardSessionRef.current = null;
    clearTimer(revealTimerRef);
    setSheetMode(restoreMode, { animate: true, viewport });
  }, [clearTimer, setSheetMode]);

  const updateViewport = React.useCallback(() => {
    const viewport = getViewport();
    const session = keyboardSessionRef.current;
    if (!session) {
      setSheetMode(modeRef.current, { animate: false, viewport });
      return;
    }

    session.keyboardVisible = session.baselineHeight - viewport.height > KEYBOARD_OPEN_THRESHOLD;
    const overlap = keyboardOverlapOf(viewport);
    if (session.dismissToDefault) {
      if (session.keyboardVisible) {
        setSheetMode('default', { animate: false, viewport, keyboardOverlap: overlap });
      } else if (session.pendingBlur || !isKeyboardControl(document.activeElement)) {
        restoreKeyboardSession(session, viewport);
      }
      return;
    }

    if (document.activeElement === session.target) {
      setSheetMode(modeRef.current, { animate: false, viewport, keyboardOverlap: overlap });
      scheduleFocusedReveal(session.target);
      return;
    }

    if (session.pendingBlur) {
      if (session.keyboardVisible) {
        setSheetMode(modeRef.current, { animate: false, viewport, keyboardOverlap: overlap });
      } else {
        restoreKeyboardSession(session, viewport);
      }
    }
  }, [restoreKeyboardSession, scheduleFocusedReveal, setSheetMode]);

  const dismissKeyboardToDefault = React.useCallback(() => {
    const session = keyboardSessionRef.current;
    if (!session) return;
    session.dismissToDefault = true;
    session.pendingBlur = true;
    session.restoreMode = 'default';
    clearTimer(revealTimerRef);
    const active = document.activeElement;
    if (isKeyboardControl(active) && active !== session.target) active.blur();
    else if (active === session.target) session.target.blur();
    const viewport = getViewport();
    session.keyboardVisible = session.baselineHeight - viewport.height > KEYBOARD_OPEN_THRESHOLD;
    setSheetMode('default', {
      animate: true,
      viewport,
      keyboardOverlap: session.keyboardVisible ? keyboardOverlapOf(viewport) : 0,
    });
  }, [clearTimer, setSheetMode]);

  const updateDrag = React.useCallback((x: number, y: number, pointerId: number): void => {
    const gesture = gestureRef.current;
    if (!gesture || gesture.pointerId !== pointerId || gesture.cancelled || gesture.dismissedKeyboard) return;
    const deltaX = x - gesture.startX;
    const deltaY = y - gesture.startY;
    if (Math.abs(deltaX) > Math.abs(deltaY) && Math.abs(deltaX) > DRAG_START_THRESHOLD) {
      gesture.cancelled = true;
      if (!gesture.dismissedKeyboard) setSheetMode(gesture.startMode, { animate: true });
      return;
    }
    if (Math.abs(deltaY) < DRAG_START_THRESHOLD) return;

    gesture.moved = true;
    const keyboardSession = keyboardSessionRef.current;
    if (keyboardSession) {
      if (deltaY > 0 && !gesture.dismissedKeyboard) {
        gesture.dismissedKeyboard = true;
        dismissKeyboardToDefault();
      }
      // An upward drag while the keyboard is open must remain full, never dismiss.
      return;
    }

    const viewportHeight = gesture.viewportHeight;
    const defaultPixels = viewportHeight * defaultHeightRatio;
    const sheet = sheetRef.current;
    if (!sheet) return;
    sheet.style.transition = 'none';
    sheet.style.maxHeight = `${viewportHeight}px`;

    if (gesture.startMode === 'default') {
      if (deltaY < 0) {
        const height = Math.min(viewportHeight, defaultPixels - deltaY);
        heightRef.current = height;
        sheet.style.height = `${height}px`;
        sheet.style.top = 'auto';
        sheet.style.bottom = '0px';
        sheet.style.transform = 'translate3d(0, 0, 0)';
      } else {
        heightRef.current = defaultPixels;
        sheet.style.height = `${defaultPixels}px`;
        sheet.style.top = 'auto';
        sheet.style.bottom = '0px';
        sheet.style.transform = `translate3d(0, ${deltaY}px, 0)`;
      }
      return;
    }

    if (deltaY > 0) {
      const height = Math.max(defaultPixels, viewportHeight - deltaY);
      heightRef.current = height;
      sheet.style.height = `${height}px`;
      sheet.style.top = 'auto';
      sheet.style.bottom = '0px';
      sheet.style.transform = 'translate3d(0, 0, 0)';
    }
  }, [defaultHeightRatio, dismissKeyboardToDefault, setSheetMode]);

  /**
   * Drops transient interaction refs/timers (and optionally blurs a focused
   * field) WITHOUT writing the sheet's inline styles or mode.
   *
   * Close initiation must never touch transform/height: Vaul owns the exit
   * animation and animates transform from the sheet's CURRENT visual
   * position (mid-drag offset, full height, keyboard-grown position) to
   * fully closed. Resetting transform here raced that animation — the sheet
   * snapped back toward its resting position before sliding away (the
   * visible "jump to the default snap point"), and when Vaul initiated the
   * close (backdrop tap, Escape) the reset landed after Vaul had already
   * set its close transform, cancelling the slide-out altogether. Mode and
   * height are re-initialized on the next open (attachSheet + the open
   * effect below), so nothing needs tearing down here.
   */
  const clearInteractionState = React.useCallback((blurActiveInput: boolean) => {
    gestureRef.current = null;
    keyboardSessionRef.current = null;
    clearTimer(revealTimerRef);
    clearTimer(blurTimerRef);
    const sheet = sheetRef.current;
    if (blurActiveInput && isKeyboardControl(document.activeElement) && sheet?.contains(document.activeElement)) {
      document.activeElement.blur();
    }
  }, [clearTimer]);

  const handleOpenChange = React.useCallback((nextOpen: boolean) => {
    if (!nextOpen) clearInteractionState(true);
    onOpenChange(nextOpen);
  }, [clearInteractionState, onOpenChange]);

  const finishDrag = React.useCallback((pointerId: number, finalY: number) => {
    const gesture = gestureRef.current;
    if (!gesture || gesture.pointerId !== pointerId) return;
    updateDrag(gesture.startX, finalY, pointerId);
    gestureRef.current = null;

    const sheet = sheetRef.current;
    if (sheet) sheet.style.transition = SHEET_TRANSITION;
    if (!gesture.moved || gesture.cancelled || gesture.dismissedKeyboard) return;

    const deltaY = finalY - gesture.startY;
    const elapsed = Math.max(1, Date.now() - gesture.startedAt);
    const distance = Math.abs(deltaY);
    const isFastSwipe = distance >= MIN_FAST_SWIPE_DISTANCE && distance / elapsed >= FAST_SWIPE_VELOCITY;
    const travel = Math.max(1, gesture.viewportHeight - gesture.viewportHeight * defaultHeightRatio);

    if (gesture.startMode === 'default') {
      if (deltaY < 0) {
        const expandThreshold = Math.max(48, travel * 0.2);
        setSheetMode(distance >= expandThreshold || isFastSwipe ? 'full' : 'default', { animate: true });
      } else {
        const dismissThreshold = Math.max(72, gesture.viewportHeight * defaultHeightRatio * 0.18);
        if (distance >= dismissThreshold || isFastSwipe) handleOpenChange(false);
        else setSheetMode('default', { animate: true });
      }
      return;
    }

    if (deltaY > 0) {
      const collapseThreshold = Math.max(56, travel * 0.2);
      setSheetMode(distance >= collapseThreshold || isFastSwipe ? 'default' : 'full', { animate: true });
    } else {
      setSheetMode('full', { animate: true });
    }
  }, [defaultHeightRatio, handleOpenChange, setSheetMode, updateDrag]);

  /**
   * Expand/collapse activation shared by pointer taps and keyboard
   * activation. During a keyboard session the handle collapses the sheet to
   * its default height and dismisses the keyboard instead of merely
   * toggling mode, so the focused field never loses its place silently.
   */
  const toggleForKeyboardActivation = () => {
    if (keyboardSessionRef.current) {
      if (modeRef.current === 'full') dismissKeyboardToDefault();
      return;
    }
    setSheetMode(modeRef.current === 'full' ? 'default' : 'full', { animate: true });
  };

  const handlePointerDown = (event: React.PointerEvent<HTMLButtonElement>) => {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    const keyboardSession = keyboardSessionRef.current;
    if (keyboardSession && document.activeElement === keyboardSession.target) {
      // Preserve the focused input until the user actually drags down to dismiss the keyboard.
      event.preventDefault();
    }
    gestureRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      startedAt: Date.now(),
      startMode: modeRef.current,
      viewportHeight: getViewport().layoutHeight,
      moved: false,
      cancelled: false,
      dismissedKeyboard: false,
    };
    const sheet = sheetRef.current;
    if (sheet) sheet.style.transition = 'none';
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // Pointer capture is not available in every test environment.
    }
  };

  const handlePointerMove = (event: React.PointerEvent<HTMLButtonElement>) => {
    updateDrag(event.clientX, event.clientY, event.pointerId);
    if (gestureRef.current?.moved) event.preventDefault();
  };

  const handlePointerUp = (event: React.PointerEvent<HTMLButtonElement>) => {
    const gesture = gestureRef.current;
    finishDrag(event.pointerId, event.clientY);
    // A press that never became a drag is a tap: toggle expand/collapse
    // (animated). Pointer taps are handled here rather than in onClick so
    // they still work when the press preserved a focused field (pointerdown
    // preventDefault), and so a drag release can never double as a tap.
    // Keyboard activation (Enter/Space) arrives separately via the button's
    // click with detail === 0.
    if (
      gesture &&
      gesture.pointerId === event.pointerId &&
      !gesture.moved &&
      !gesture.cancelled &&
      !gesture.dismissedKeyboard
    ) {
      toggleForKeyboardActivation();
    }
  };

  const handlePointerCancel = (event: React.PointerEvent<HTMLButtonElement>) => {
    const gesture = gestureRef.current;
    if (!gesture || gesture.pointerId !== event.pointerId) return;
    gestureRef.current = null;
    const sheet = sheetRef.current;
    if (sheet) sheet.style.transition = SHEET_TRANSITION;
    if (gesture.dismissedKeyboard) return;
    setSheetMode(gesture.startMode, { animate: true });
  };

  const onHandleKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>) => {
    if (event.key === 'ArrowUp' || event.key === 'End') {
      event.preventDefault();
      setSheetMode('full', { animate: true });
    } else if (event.key === 'ArrowDown' || event.key === 'Home') {
      event.preventDefault();
      if (keyboardSessionRef.current) dismissKeyboardToDefault();
      else if (modeRef.current === 'full') setSheetMode('default', { animate: true });
      else handleOpenChange(false);
    }
  };

  React.useEffect(() => {
    if (!open) {
      clearInteractionState(false);
      return;
    }

    const viewport = getViewport();
    modeRef.current = defaultMode;
    setMode(defaultMode);
    writeHeight(
      heightForMode(defaultMode, viewport),
      viewport,
      {
        transition: 'none',
        transform: 'translate3d(0, 0, 0)',
      },
    );
    window.requestAnimationFrame(() => {
      if (sheetRef.current) sheetRef.current.style.transition = SHEET_TRANSITION;
    });

    const onViewportResize = () => updateViewport();
    const onViewportScroll = () => {
      if (keyboardSessionRef.current || modeRef.current === 'full') updateViewport();
    };
    const onDocumentFocus = (event: FocusEvent) => {
      const target = event.target;
      const sheet = sheetRef.current;
      if (
        !(target instanceof HTMLElement) ||
        !isKeyboardControl(target) ||
        !sheet?.contains(target)
      ) return;

      let session = keyboardSessionRef.current;
      const viewport = getViewport();
      if (!session) {
        session = {
          target,
          baselineHeight: Math.max(window.innerHeight, viewport.height),
          restoreMode: modeRef.current,
          keyboardVisible: false,
          pendingBlur: false,
          dismissToDefault: false,
          revealScheduled: false,
        };
        keyboardSessionRef.current = session;
      } else {
        session.target = target;
        session.pendingBlur = false;
        session.dismissToDefault = false;
        session.revealScheduled = false;
      }
      session.keyboardVisible = session.baselineHeight - viewport.height > KEYBOARD_OPEN_THRESHOLD;
      // The mode does not change on focus: once the keyboard starts
      // resizing the visual viewport, updateViewport grows the sheet by the
      // keyboard overlap from its fixed bottom anchor, and the reveal
      // scrolls the focused control into the visible area.
      setSheetMode(modeRef.current, {
        animate: !session.keyboardVisible,
        viewport,
        keyboardOverlap: session.keyboardVisible ? keyboardOverlapOf(viewport) : 0,
      });
      scheduleFocusedReveal(target);
    };

    const onDocumentBlur = () => {
      clearTimer(blurTimerRef);
      blurTimerRef.current = window.setTimeout(() => {
        blurTimerRef.current = null;
        const session = keyboardSessionRef.current;
        if (!session) return;
        const active = document.activeElement;
        if (isKeyboardControl(active) && sheetRef.current?.contains(active)) {
          session.target = active;
          session.pendingBlur = false;
          session.dismissToDefault = false;
          session.revealScheduled = false;
          return;
        }
        session.pendingBlur = true;
        const viewport = getViewport();
        session.keyboardVisible = session.baselineHeight - viewport.height > KEYBOARD_OPEN_THRESHOLD;
        if (session.keyboardVisible) {
          const overlap = keyboardOverlapOf(viewport);
          if (session.dismissToDefault) setSheetMode('default', { animate: false, viewport, keyboardOverlap: overlap });
          else setSheetMode(modeRef.current, { animate: false, viewport, keyboardOverlap: overlap });
        } else {
          restoreKeyboardSession(session, viewport);
        }
      }, BLUR_SETTLE_DELAY);
    };

    const sheet = sheetRef.current;
    sheet?.addEventListener('focusin', onDocumentFocus, true);
    sheet?.addEventListener('focusout', onDocumentBlur, true);
    window.addEventListener('resize', onViewportResize);
    window.visualViewport?.addEventListener('resize', onViewportResize);
    window.visualViewport?.addEventListener('scroll', onViewportScroll);

    return () => {
      sheet?.removeEventListener('focusin', onDocumentFocus, true);
      sheet?.removeEventListener('focusout', onDocumentBlur, true);
      window.removeEventListener('resize', onViewportResize);
      window.visualViewport?.removeEventListener('resize', onViewportResize);
      window.visualViewport?.removeEventListener('scroll', onViewportScroll);
      clearTimer(revealTimerRef);
      clearTimer(blurTimerRef);
    };
  }, [
    clearInteractionState,
    clearTimer,
    defaultMode,
    heightForMode,
    open,
    restoreKeyboardSession,
    scheduleFocusedReveal,
    setSheetMode,
    sheetElement,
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
        data-draggable-bottom-sheet-state={mode}
        className={cn(
          'mt-0 flex w-full flex-col gap-0 overflow-hidden rounded-t-3xl border-x-0 border-b-0 p-0 transition-[height,transform] duration-300 ease-out',
          className,
        )}
        style={{
          height: defaultMode === 'full' ? `${fullRatio * 100}dvh` : `${defaultHeightRatio * 100}dvh`,
          maxHeight: '100dvh',
          touchAction: 'pan-y',
        }}
      >
        <button
          type="button"
          data-draggable-bottom-sheet-handle=""
          aria-label={mode === 'full' ? 'Collapse bottom sheet' : 'Expand bottom sheet'}
          aria-expanded={mode === 'full'}
          onClick={(event) => {
            if (event.detail === 0) toggleForKeyboardActivation();
          }}
          onKeyDown={onHandleKeyDown}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerCancel}
          className="relative z-10 flex w-full shrink-0 items-center justify-center border-0 bg-transparent pt-[max(0.75rem,env(safe-area-inset-top))] pb-3 text-transparent shadow-none outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring touch-none"
          style={{ touchAction: 'none' }}
        >
          <span className="h-1 w-10 rounded-full bg-muted-foreground/35" aria-hidden="true" />
        </button>
        {/*
          Pinned header: title and close live OUTSIDE the scroll region so
          they stay reachable at every sheet height and cannot scroll away
          with the content. The row reserves the space above the scrolling
          content; only the region below scrolls.
        */}
        <div className="flex shrink-0 items-start justify-between gap-3 border-b border-border/80 px-4 pb-3">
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
        <div
          data-draggable-bottom-sheet-scroll=""
          className={cn(
            'draggable-bottom-sheet-scroll min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-[max(1.25rem,env(safe-area-inset-bottom))] pt-3',
            scrollClassName,
          )}
        >
          {children}
        </div>
      </DrawerContent>
    </Drawer>
  );
}
