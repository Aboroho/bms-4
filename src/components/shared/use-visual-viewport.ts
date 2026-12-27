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
 */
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
    };
  }, [heightVar, topVar, target]);

  return ref;
}
