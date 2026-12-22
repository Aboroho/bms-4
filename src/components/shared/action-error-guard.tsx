'use client';

import * as React from 'react';
import { toast } from 'sonner';
import { can } from '@/lib/auth/authorize';

/**
 * A last-resort safety net so a failed server action never looks like nothing
 * happened.
 *
 * Server actions are called all over the client with `await action(...)`. If the
 * network drops, the session expires mid-click, or the server throws, the
 * promise rejects — and without a handler the button simply stops spinning with
 * no explanation. This listens for those unhandled rejections and shows one
 * clear, non-technical message.
 *
 * It deliberately does not fire for user-cancelled navigations or aborts.
 */
export function ActionErrorGuard() {
  const lastShown = React.useRef(0);

  React.useEffect(() => {
    const onUnhandled = (event: PromiseRejectionEvent) => {
      const reason = event.reason as { name?: string; message?: string } | undefined;
      const name = reason?.name ?? '';
      const message = reason?.message ?? String(reason ?? '');

      // Navigations and intentional aborts are not failures.
      if (name === 'AbortError' || /NEXT_(REDIRECT|NOT_FOUND)/.test(message)) return;
      // Next.js surfaces its own error overlay for render errors; do not double up.
      if (/^Minified React error|is not a function|Cannot read propert/.test(message)) {
        console.error('[action-error]', reason);
      }

      // Throttle: a burst of parallel failures should produce one message.
      const now = Date.now();
      if (now - lastShown.current < 4000) return;
      lastShown.current = now;

      const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
      toast.error(
        offline ? 'You are offline.' : 'That action did not go through.',
        {
          description: offline
            ? 'Reconnect and try again — nothing was saved.'
            : 'The server did not respond. Your changes were not saved; try again in a moment.',
          duration: 8000,
        },
      );
      console.error('[action-error]', reason);
    };

    const onOffline = () => toast.error('Connection lost', { description: 'You can keep reading, but saving is paused until the connection returns.' });
    const onOnline = () => toast.success('Back online.');

    window.addEventListener('unhandledrejection', onUnhandled);
    window.addEventListener('offline', onOffline);
    window.addEventListener('online', onOnline);
    return () => {
      window.removeEventListener('unhandledrejection', onUnhandled);
      window.removeEventListener('offline', onOffline);
      window.removeEventListener('online', onOnline);
    };
  }, []);

  return null;
}
