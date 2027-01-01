'use client';

import * as React from 'react';

/**
 * Keeps a surface glued to the VISIBLE viewport on mobile, where the
 * on-screen keyboard shrinks `window.visualViewport` but not the layout
 * viewport (so `100dvh`/`fixed` alone strands bottom-anchored UI under the
 * keyboard on iOS Safari and older Android Chrome).
 *
 * The hook writes two CSS custom properties and nothing else:
 *
 *  - events (`visualViewport` resize/scroll) are coalesced through
 *    `requestAnimationFrame`, so a burst of keyboard-animation frames
 *    becomes at most one style write per frame;
 *  - there is NO React state, so consumers never re-render while the
 *    keyboard animates (no layout thrash, no jump);
 *  - writes happen only when a value actually changed, and cleanup removes
 *    the variables, restoring plain `100dvh` behaviour.
 *
 * Defaults preserve the original chat-shell behaviour exactly (variables
 * `--chat-vv-height`/`--chat-vv-top` on the returned ref element). Pass
 * `target: 'document'` to write the variables on `<html>` instead, for
 * shell-level consumers whose positioned descendants (e.g. the fixed
 * bottom navigation) are not inside the element the hook is attached to.
 * Desktop and non-supporting browsers simply track the window height with
 * an offset of 0, which consumers treat as the no-keyboard layout.
 *
 * The document-target instance additionally maintains a `data-keyboard-open`
 * attribute on `<html>`: it is set only while the visual viewport is
 * genuinely shrunk by the on-screen keyboard (layout height minus visible
 * height beyond the threshold, at an unzoomed scale, WHILE a text-entry
 * element holds focus) and removed as soon as any of those signals says the
 * keyboard is gone. The focus condition is what separates the keyboard from
 * browser chrome: mobile browsers resize the visual viewport transiently as
 * their toolbars collapse and expand during ordinary scrolling, and that
 * movement used to be read as a keyboard, hiding the mobile bottom
 * navigation mid-scroll. The attribute flips at most twice per keyboard
 * open/close and never re-renders React, so CSS consumers (the mobile
 * bottom navigation) can hide/show in sync with the keyboard without
 * flickering through the animation frames. Ordinary window resizes, page
 * scrolling and toolbar movement never trip it; switching between inputs
 * keeps the keyboard open, hence the attribute stays set.
 */
/** Visible-vs-layout shrink (px) beyond which the on-screen keyboard is considered open. */
const KEYBOARD_OPEN_THRESHOLD_PX = 100;

/**
 * Input types that raise an on-screen keyboard. Anything else (buttons,
 * checkboxes, dates, color pickers…) opens a picker or nothing at all.
 */
const TEXT_INPUT_TYPES = new Set(['', 'text', 'search', 'tel', 'url', 'email', 'password', 'number']);

/**
 * Whether the currently focused element is one an on-screen keyboard could
 * have been raised for. This is the reliable context signal that separates a
 * REAL keyboard from browser-chrome movement: mobile browsers collapse and
 * expand their toolbars while the page scrolls, and during those transitions
 * Android Chrome and iOS Safari can transiently report a visual viewport
 * smaller than `window.innerHeight` — by more than the toolbar's own height
 * — with no keyboard anywhere in sight. A keyboard cannot exist without a
 * focused text-entry element, so a shrink that arrives while nothing (or a
 * button) is focused is ordinary scrolling, never a keyboard. Focus moving
 * between two inputs keeps the signal true throughout, so switching fields
 * never flickers the state off and back on.
 */
function isTextEntryFocused(): boolean {
  const active = document.activeElement;
  if (!active || active === document.body || active === document.documentElement) return false;
  if (active instanceof HTMLElement && active.isContentEditable) return true;
  if (active instanceof HTMLTextAreaElement) return true;
  if (active instanceof HTMLInputElement) return TEXT_INPUT_TYPES.has(active.type.toLowerCase());
  return false;
}

export function useVisualViewport<T extends HTMLElement>(options?: {
  heightVar?: string;
  topVar?: string;
  target?: 'element' | 'document';
}) {
  const heightVar = options?.heightVar ?? '--chat-vv-height';
  const topVar = options?.topVar ?? '--chat-vv-top';
  const target = options?.target ?? 'element';
  const ref = React.useRef<T | null>(null);

  React.useEffect(() => {
    const element = target === 'document' ? document.documentElement : ref.current;
    if (!element) return;
    const viewport = typeof window !== 'undefined' ? window.visualViewport : null;
    let frame = 0;
    let lastHeight = '';
    let lastTop = '';
    let keyboardOpen = false;

    const update = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const height = viewport ? viewport.height : window.innerHeight;
        const top = viewport ? viewport.offsetTop : 0;
        // Coalesced per animation frame, and written only when the visible
        // viewport actually changed — keyboard open/close animations emit
        // many marginally-different frames, and identical values are no-ops.
        const heightPx = `${Math.max(0, Math.round(height))}px`;
        const topPx = `${Math.max(0, Math.round(top))}px`;
        if (heightPx !== lastHeight) {
          lastHeight = heightPx;
          element.style.setProperty(heightVar, heightPx);
        }
        if (topPx !== lastTop) {
          lastTop = topPx;
          element.style.setProperty(topVar, topPx);
        }
        if (target === 'document') {
          // Keyboard visibility for shell-level CSS (the bottom navigation
          // hides while the keyboard is up). Written to a document attribute
          // ONLY when the boolean actually flips — never per animation
          // frame, never via React state. Two guards keep viewport noise
          // from masquerading as a keyboard:
          //   • the scale guard — pinch-zoom also shrinks the CSS-pixel
          //     height, but a zoomed viewport is not a keyboard;
          //   • the focus guard — a keyboard-size shrink while NO text-entry
          //     element is focused is browser chrome (toolbar collapse and
          //     expansion during scrolling, elastic overscroll), which mobile
          //     browsers report as transient visual-viewport resizes. That
          //     transient used to flip the attribute on during ordinary
          //     scrolling and hid the bottom navigation; requiring a focused
          //     text-entry element filters it out, because the software
          //     keyboard only ever exists while something typeable holds
          //     focus. Scrolling with the keyboard open keeps both signals
          //     true, so the navigation stays hidden exactly as intended.
          const scale = viewport?.scale ?? 1;
          const isKeyboardOpen =
            scale <= 1.05 &&
            window.innerHeight - Math.round(height) > KEYBOARD_OPEN_THRESHOLD_PX &&
            isTextEntryFocused();
          if (isKeyboardOpen !== keyboardOpen) {
            keyboardOpen = isKeyboardOpen;
            if (keyboardOpen) {
              document.documentElement.dataset.keyboardOpen = 'true';
            } else {
              delete document.documentElement.dataset.keyboardOpen;
            }
          }
        }
      });
    };

    let focusoutTimer = 0;
    // Focus moved: re-run the same coalesced update. The shrink state may not
    // have changed (switching inputs keeps the keyboard open → no flip), but
    // the focus signal itself may have.
    const onFocusChange = () => {
      window.clearTimeout(focusoutTimer);
      update();
    };
    // A focusout while the shrink persists gets one delayed re-check: if the
    // keyboard genuinely closed, the resize events already handled it; if a
    // resize is still pending (keyboard closing after blur), this catches it.
    const onFocusOut = () => {
      window.clearTimeout(focusoutTimer);
      focusoutTimer = window.setTimeout(update, 350);
    };
    update();
    viewport?.addEventListener('resize', update);
    viewport?.addEventListener('scroll', update);
    window.addEventListener('resize', update);
    window.addEventListener('orientationchange', update);
    document.addEventListener('focusin', onFocusChange);
    document.addEventListener('focusout', onFocusOut);

    return () => {
      cancelAnimationFrame(frame);
      window.clearTimeout(focusoutTimer);
      viewport?.removeEventListener('resize', update);
      viewport?.removeEventListener('scroll', update);
      window.removeEventListener('resize', update);
      window.removeEventListener('orientationchange', update);
      document.removeEventListener('focusin', onFocusChange);
      document.removeEventListener('focusout', onFocusOut);
      element.style.removeProperty(heightVar);
      element.style.removeProperty(topVar);
      if (target === 'document') {
        delete document.documentElement.dataset.keyboardOpen;
      }
    };
  }, [heightVar, topVar, target]);

  return ref;
}
