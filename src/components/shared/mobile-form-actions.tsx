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
 * underneath it: pair it with `form-action-bar-space`.
 */
export function MobileFormActions({ children, className }: { children: React.ReactNode; className?: string }) {
  return (
    <div
      /*
       * `env(safe-area-inset-bottom)` keeps the buttons above the home indicator
       * on a phone with a notch, where a 10px bottom margin would sit under it.
       */
      className={cn(
        'fixed inset-x-0 bottom-0 z-30 flex items-center gap-2 border-t bg-background/95 px-4 py-2.5 pb-[max(0.625rem,env(safe-area-inset-bottom))] backdrop-blur supports-[backdrop-filter]:bg-background/80 lg:hidden',
        className,
      )}
    >
      {children}
    </div>
  );
}

/** Bottom padding a long form needs so its last field clears `MobileFormActions`. */
export const FORM_ACTION_BAR_SPACE = 'pb-24 lg:pb-0';
