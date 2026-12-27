'use client';

import * as React from 'react';

/**
 * Keeps a full-screen chat shell glued to the VISIBLE viewport on mobile,
 * where the on-screen keyboard shrinks `window.visualViewport` but not the
 * layout viewport (so `100dvh`/`fixed inset-0` alone strands the composer
 * under the keyboard on iOS Safari and older Android Chrome).
 *
 * The hook writes two CSS custom properties on the target element —
 * `--chat-vv-height` and `--chat-vv-top` — and nothing else:
 *
 *  - events (`visualViewport` resize/scroll) are coalesced through
 *    `requestAnimationFrame`, so a burst of keyboard-animation frames
 *    becomes at most one style write per frame;
 *  - there is NO React state, so the hook never re-renders the chat while
 *    the keyboard animates (no layout thrash, no jump);
 *  - cleanup removes the variables, restoring plain `100dvh` behaviour.
 *
 * The shell positions itself with `top: var(--chat-vv-top, 0px)` and
 * `height: var(--chat-vv-height, 100dvh)`, so the header stays put, the
 * message list flexes, and the composer rides the visible bottom edge as
 * the keyboard opens and closes. Desktop/non-supporting browsers simply
 * never set the variables and keep the `100dvh` fallback.
 */
export function useVisualViewport<T extends HTMLElement>() {
  const ref = React.useRef<T | null>(null);

  React.useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const viewport = typeof window !== 'undefined' ? window.visualViewport : null;
    let frame = 0;
    let lastHeight = '';
    let lastTop = '';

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
          element.style.setProperty('--chat-vv-height', heightPx);
        }
        if (topPx !== lastTop) {
          lastTop = topPx;
          element.style.setProperty('--chat-vv-top', topPx);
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
      element.style.removeProperty('--chat-vv-height');
      element.style.removeProperty('--chat-vv-top');
    };
  }, []);

  return ref;
}
