'use client';

import * as React from 'react';
import { cn } from '@/lib/utils';

/**
 * Primary actions for a long form, pinned to the bottom of the screen.
 *
 * A form tall enough to need scrolling puts its submit button at the very
 * bottom, past every section the user still has to fill in. On a desktop that is
 * fine when a sidebar keeps it in view; on a phone it means finishing the form,
 * then scrolling another screen and a half to submit it. This bar keeps the
 * action reachable from anywhere in the form.
 *
 * It is a strip rather than a floating pill so it reads as part of the page and
 * not as an overlay competing with the content. It is `lg:hidden` by default,
 * because a desktop layout that already shows its own buttons beside the form
 * does not need a second copy — pass `showOnDesktop` for a form long enough to
 * want the bar at every width, such as the product form, where the action used
 * to sit in two different places depending on the screen size.
 *
 * The form needs bottom padding while this is present, or the last field hides
 * underneath it: pair it with `FORM_ACTION_BAR_SPACE`, or with
 * `FORM_ACTION_BAR_SPACE_ALWAYS` when the bar is also shown on desktop. The app
 * shell separately reserves space for the bottom navigation.
 */
const KEYBOARD_CONTROL_SELECTOR = [
  'input:not([type="button"]):not([type="submit"]):not([type="reset"]):not([type="checkbox"]):not([type="radio"]):not([type="file"]):not([type="image"]):not([type="range"]):not([type="color"]):not([type="hidden"])',
  'textarea',
  'select',
  '[contenteditable="true"]',
].join(', ');

/** A virtual keyboard eats far more than this; a browser address bar does not. */
const KEYBOARD_HEIGHT_THRESHOLD = 100;

function isKeyboardControl(element: EventTarget | null): element is HTMLElement {
  return element instanceof HTMLElement && element.matches(KEYBOARD_CONTROL_SELECTOR);
}

/**
 * Whether the virtual keyboard is currently open.
 *
 * Detection compares the visual viewport against a baseline captured while a
 * text-entry control gained focus with the keyboard closed. Ordinary resizes
 * — the mobile address bar showing/hiding, scrolling chrome — move the
 * viewport by much less than the 100px threshold and never trip it, and the
 * baseline is only ever re-anchored while the keyboard is known closed, so
 * hopping from field to field with the keyboard up cannot launder a shrunken
 * viewport into a fresh baseline.
 */
export function useVirtualKeyboardVisible(): boolean {
  const [visible, setVisible] = React.useState(false);
  const baselineRef = React.useRef<number | null>(null);
  const visibleRef = React.useRef(false);

  React.useEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return;

    const setKeyboardVisible = (next: boolean) => {
      if (visibleRef.current === next) return;
      visibleRef.current = next;
      setVisible(next);
    };

    const evaluate = () => {
      if (baselineRef.current === null) baselineRef.current = viewport.height;
      if (!visibleRef.current) {
        // Keyboard closed: keep the baseline at the tallest viewport seen, so
        // address-bar resizes in either direction stay far from the threshold.
        baselineRef.current = Math.max(baselineRef.current, viewport.height);
      }
      setKeyboardVisible(baselineRef.current - viewport.height > KEYBOARD_HEIGHT_THRESHOLD);
    };

    const onFocusIn = (event: FocusEvent) => {
      if (!isKeyboardControl(event.target)) return;
      // A fresh focus session with the keyboard down anchors a new baseline.
      if (!visibleRef.current) baselineRef.current = viewport.height;
      evaluate();
    };

    let blurTimer: number | null = null;
    const onFocusOut = (event: FocusEvent) => {
      // Moving straight into another text control keeps the session (and the
      // baseline) alive; the keyboard never closed in between.
      if (isKeyboardControl(event.relatedTarget)) return;
      if (blurTimer !== null) window.clearTimeout(blurTimer);
      blurTimer = window.setTimeout(() => {
        blurTimer = null;
        if (isKeyboardControl(document.activeElement)) return;
        setKeyboardVisible(false);
        baselineRef.current = viewport.height;
      }, 300);
    };

    viewport.addEventListener('resize', evaluate);
    document.addEventListener('focusin', onFocusIn);
    document.addEventListener('focusout', onFocusOut);
    return () => {
      viewport.removeEventListener('resize', evaluate);
      document.removeEventListener('focusin', onFocusIn);
      document.removeEventListener('focusout', onFocusOut);
      if (blurTimer !== null) window.clearTimeout(blurTimer);
    };
  }, []);

  return visible;
}

export function MobileFormActions({
  children,
  className,
  showOnDesktop = false,
}: {
  children: React.ReactNode;
  className?: string;
  /** Keep the bar at every width instead of hiding it from `lg` upwards. */
  showOnDesktop?: boolean;
}) {
  // While the virtual keyboard is open the pinned bar would float over the
  // keys (or, worse, be shoved above them and cover the field being typed
  // into). Hide it outright for the duration; it returns when the keyboard
  // closes. It is never repositioned above the keyboard.
  const keyboardVisible = useVirtualKeyboardVisible();
  return (
    <div
      /*
       * On phones (<md) the app also shows a fixed bottom navigation bar, so this
       * action strip sits above it. On md+ the bottom nav is hidden and the strip
       * anchors to the viewport bottom, padded by the device's safe-area inset so
       * the buttons clear a home indicator on a notched phone.
       */
      data-testid="form-action-bar"
      className={cn(
        'fixed inset-x-0 z-40 border-t border-border/80 bg-card px-4 pt-2.5 shadow-[0_-8px_24px_-12px_rgba(15,23,42,0.22)]',
        keyboardVisible && 'hidden',
        showOnDesktop ? undefined : 'lg:hidden',
        'bottom-[var(--mobile-bottom-nav-height)] md:bottom-0 pb-[max(0.625rem,env(safe-area-inset-bottom))] md:pb-[max(0.625rem,env(safe-area-inset-bottom))]',
        className,
      )}
    >
      {/* The buttons stay aligned with the form's own column on a wide screen. */}
      <div className={cn('flex items-center gap-2', showOnDesktop && 'mx-auto w-full max-w-5xl')}>{children}</div>
    </div>
  );
}

/** Bottom padding a long form needs so its last field clears `MobileFormActions`; the app shell reserves the navigation height. */
export const FORM_ACTION_BAR_SPACE =
  'pb-[6.5rem] md:pb-[calc(5rem+env(safe-area-inset-bottom))] lg:pb-0';

/**
 * The same reservation for a form whose action bar is shown at every width.
 *
 * Without it the bar covers the last control on a desktop screen, and a
 * validation message attached to it would sit behind the buttons — the bar is
 * fixed, so only real padding on the document keeps it clear.
 */
export const FORM_ACTION_BAR_SPACE_ALWAYS =
  'pb-[6.5rem] md:pb-[calc(5rem+env(safe-area-inset-bottom))] lg:pb-[calc(5rem+env(safe-area-inset-bottom))]';
