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
 * height beyond the threshold, at an unzoomed scale) and removed as soon as
 * the keyboard closes. The attribute flips at most twice per keyboard
 * open/close and never re-renders React, so CSS consumers (the mobile
 * bottom navigation) can hide/show in sync with the keyboard without
 * flickering through the animation frames. Ordinary window resizes and
 * page scrolling change neither the overlap nor the scale, so they never
 * trip it; switching between inputs keeps the keyboard open, hence the
 * attribute stays set.
 */
/** Visible-vs-layout shrink (px) beyond which the on-screen keyboard is considered open. */
const KEYBOARD_OPEN_THRESHOLD_PX = 100;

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
          // frame, never via React state. The scale guard keeps pinch-zoom
          // (which also shrinks the CSS-pixel height) from masquerading as
          // a keyboard.
          const scale = viewport?.scale ?? 1;
          const isKeyboardOpen =
            scale <= 1.05 && window.innerHeight - Math.round(height) > KEYBOARD_OPEN_THRESHOLD_PX;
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

    update();
    viewport?.addEventListener('resize', update);
    viewport?.addEventListener('scroll', update);
    window.addEventListener('resize', update);
    window.addEventListener('orientationchange', update);

    return () => {
      cancelAnimationFrame(frame);
      viewport?.removeEventListener('resize', update);
      viewport?.removeEventListener('scroll', update);
      window.removeEventListener('resize', update);
      window.removeEventListener('orientationchange', update);
      element.style.removeProperty(heightVar);
      element.style.removeProperty(topVar);
      if (target === 'document') {
        delete document.documentElement.dataset.keyboardOpen;
      }
    };
  }, [heightVar, topVar, target]);

  return ref;
}
