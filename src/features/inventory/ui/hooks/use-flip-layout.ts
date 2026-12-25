'use client';

import * as React from 'react';

/**
 * FLIP layout transitions for a keyed list.
 *
 * Cards are measured after every commit. When a commit changes the set of
 * rendered keys — because an item was removed — every surviving card whose
 * box moved is animated from its previous position to its new one, using the
 * Web Animations API. The inversion is computed from the measured left/top, so
 * a card that moves across *and* down (a two-column grid collapsing, say) is
 * animated along both axes at once rather than snapping.
 *
 * This is deliberately tiny and dependency-free: no animation library is
 * pulled in just for one workspace. It degrades to a no-op when the environment
 * has no `Element.animate` (jsdom in tests) and honours reduced-motion.
 */
export function useFlipLayout(options: { durationMs?: number } = {}) {
  const duration = options.durationMs ?? 280;
  const nodes = React.useRef(new Map<string, HTMLElement>());
  const lastRects = React.useRef(new Map<string, DOMRect>());

  /** Ref callback for a list item; call with the same key on every render. */
  const register = React.useCallback((key: string) => (node: HTMLElement | null) => {
    if (node) nodes.current.set(key, node);
    else nodes.current.delete(key);
  }, []);

  /** Stops any in-flight animation and forgets measurements (store switch). */
  const reset = React.useCallback(() => {
    for (const node of nodes.current.values()) {
      if (typeof node.getAnimations === 'function') {
        for (const animation of node.getAnimations()) animation.cancel();
      }
    }
    lastRects.current = new Map();
  }, []);

  // Runs after every commit. Measurement is unconditional so the "before"
  // positions are always current, and the animation is only started when a
  // surviving element actually moved.
  React.useLayoutEffect(() => {
    const previous = lastRects.current;
    const next = new Map<string, DOMRect>();
    for (const [key, node] of nodes.current) {
      next.set(key, node.getBoundingClientRect());
    }
    lastRects.current = next;

    if (previous.size === 0) return;
    if (prefersReducedMotion()) return;

    for (const [key, rect] of next) {
      const before = previous.get(key);
      if (!before) continue;
      const dx = before.left - rect.left;
      const dy = before.top - rect.top;
      if (Math.abs(dx) < 1 && Math.abs(dy) < 1) continue;
      const node = nodes.current.get(key);
      if (!node || typeof node.animate !== 'function') continue;
      // FLIP: invert to where the element was, then play to where it now is.
      node.animate(
        [{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'translate(0, 0)' }],
        { duration, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' },
      );
    }
  });

  return { register, reset };
}

function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined'
    && typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}
