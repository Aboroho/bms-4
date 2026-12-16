'use client';

import * as React from 'react';
import { cn } from '@/lib/utils';

/**
 * Primary actions for a long form, pinned to the bottom of a phone screen.
 *
 * A form tall enough to need scrolling puts its submit button at the very
 * bottom, past every section the user still has to fill in. On a desktop that is
 * fine — the sidebar keeps it in view. On a phone it means finishing the form,
 * then scrolling another screen and a half to submit it. This bar keeps the
 * action reachable from anywhere in the form.
 *
 * It is a strip rather than a floating pill so it reads as part of the page and
 * not as an overlay competing with the content, and it is `lg:hidden` because a
 * desktop already has the real button visible in the sidebar.
 *
 * The form needs bottom padding while this is present, or the last field hides
 * underneath it: pair it with `FORM_ACTION_BAR_SPACE`. The app shell separately reserves space for the bottom navigation.
 */
export function MobileFormActions({ children, className }: { children: React.ReactNode; className?: string }) {
  return (
    <div
      /*
       * On phones (<md) the app also shows a fixed bottom navigation bar, so this
       * action strip sits above it. On md+ the bottom nav is hidden and the strip
       * can anchor to the viewport bottom (with safe-area padding for notched
       * devices). `lg:hidden` keeps it off desktop where the form already shows
       * its own actions.
       */
      className={cn(
        'fixed inset-x-0 z-40 flex items-center gap-2 border-t border-border/80 bg-card/95 px-4 py-2.5 shadow-[0_-8px_24px_-12px_rgba(15,23,42,0.22)] backdrop-blur-xl supports-[backdrop-filter]:bg-card/85 lg:hidden',
        'bottom-[var(--mobile-bottom-nav-height)] md:bottom-0 md:pb-[max(0.625rem,env(safe-area-inset-bottom))]',
        className,
      )}
    >
      {children}
    </div>
  );
}

/** Bottom padding a long form needs so its last field clears `MobileFormActions`; the app shell reserves the navigation height. */
export const FORM_ACTION_BAR_SPACE =
  'pb-[4.5rem] md:pb-[calc(5rem+env(safe-area-inset-bottom))] lg:pb-0';
