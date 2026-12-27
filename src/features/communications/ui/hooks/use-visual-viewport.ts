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

    const update = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const height = viewport ? viewport.height : window.innerHeight;
        const top = viewport ? viewport.offsetTop : 0;
        element.style.setProperty('--chat-vv-height', `${Math.round(height)}px`);
        element.style.setProperty('--chat-vv-top', `${Math.round(top)}px`);
      });
    };

    update();
    viewport?.addEventListener('resize', update);
    viewport?.addEventListener('scroll', update);
    window.addEventListener('resize', update);

    return () => {
      cancelAnimationFrame(frame);
      viewport?.removeEventListener('resize', update);
      viewport?.removeEventListener('scroll', update);
      window.removeEventListener('resize', update);
      element.style.removeProperty('--chat-vv-height');
      element.style.removeProperty('--chat-vv-top');
    };
  }, []);

  return ref;
}
