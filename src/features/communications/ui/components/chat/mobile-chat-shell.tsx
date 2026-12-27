'use client';

import * as React from 'react';
import { useVisualViewport } from '../../hooks/use-visual-viewport';

/**
 * The genuine full-screen mobile chat surface.
 *
 * Opening a conversation on a phone renders this shell over EVERYTHING —
 * dashboard card, Topbar and mobile bottom navigation (all z-40) sit below
 * its z-50 layer — so the chat owns the whole visual viewport: no page
 * margins, borders, headers or chrome, and no background scroll (body
 * overflow is locked for the shell’s lifetime and restored on close).
 *
 * Height follows the visual viewport via `useVisualViewport`, which keeps
 * the composer directly above the on-screen keyboard on Android Chrome and
 * iOS Safari. Safe-area insets are respected by the header/composer inside.
 * Desktop never renders this component — it keeps the three-panel layout.
 */
export function MobileChatShell({ children }: { children: React.ReactNode }) {
  const ref = useVisualViewport<HTMLDivElement>();

  React.useEffect(() => {
    // Lock BOTH html and body for the shell's lifetime: the message list
    // scrolls internally (overscroll-contain), and nothing may chain through
    // to the dashboard behind. Prior values are restored verbatim on close —
    // the list underneath keeps its own DOM/scroll/filters untouched.
    const root = document.documentElement;
    const previousRootOverflow = root.style.overflow;
    const previousRootOverscroll = root.style.overscrollBehavior;
    const previousOverflow = document.body.style.overflow;
    const previousOverscroll = document.body.style.overscrollBehavior;
    root.style.overflow = 'hidden';
    root.style.overscrollBehavior = 'none';
    document.body.style.overflow = 'hidden';
    document.body.style.overscrollBehavior = 'none';
    return () => {
      root.style.overflow = previousRootOverflow;
      root.style.overscrollBehavior = previousRootOverscroll;
      document.body.style.overflow = previousOverflow;
      document.body.style.overscrollBehavior = previousOverscroll;
    };
  }, []);

  return (
    <div
      ref={ref}
      data-mobile-chat-shell
      className="fixed inset-x-0 z-50 flex flex-col bg-background overscroll-none"
      style={{
        top: 'var(--chat-vv-top, 0px)',
        height: 'var(--chat-vv-height, 100dvh)',
      }}
    >
      {children}
    </div>
  );
}
