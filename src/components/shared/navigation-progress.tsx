'use client';

import * as React from 'react';
import { usePathname } from 'next/navigation';

/**
 * A thin progress bar at the top of the viewport while a navigation is in flight.
 *
 * App Router navigations on a data-heavy screen (an order list filtered by three
 * things) can take a second or more, and without feedback the click simply looks
 * ignored — so people click again, queueing a second navigation.
 *
 * This cannot observe the router's internal state, so it works from the two
 * observable signals: a click/focus landing on a link, and the URL changing. The
 * bar starts on the former and finishes on the latter. A short grace period
 * keeps it from flashing on instant, prefetched navigations.
 */
export function NavigationProgress() {
  // Keyed on the pathname only: `useSearchParams` would force every page under
  // the shell into a Suspense boundary for no real gain — a filter change on the
  // same path still re-renders the list, and the click that triggered it starts
  // the bar either way.
  const pathname = usePathname();
  const [active, setActive] = React.useState(false);
  const timer = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const started = React.useRef(false);

  // A first render after the URL settles finishes the bar.
  React.useEffect(() => {
    if (!started.current) return;
    started.current = false;
    setActive(false);
  }, [pathname]);

  React.useEffect(() => {
    const begin = () => {
      if (timer.current) clearTimeout(timer.current);
      // Do not flash: only show if the navigation is actually slow.
      timer.current = setTimeout(() => {
        started.current = true;
        setActive(true);
      }, 120);
    };
    const onClick = (event: MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const anchor = (event.target as HTMLElement | null)?.closest('a');
      if (!anchor || !anchor.href) return;
      if (anchor.target && anchor.target !== '_self') return;
      if (anchor.hasAttribute('download')) return;
      const url = new URL(anchor.href);
      if (url.origin !== window.location.origin) return;
      // Same URL (e.g. a filter link that resets itself) is not a navigation.
      if (url.pathname === window.location.pathname && url.search === window.location.search) return;
      begin();
    };
    // Back/forward and programmatic pushes have no click; the browser fires this
    // before it swaps the URL.
    const onPopState = () => begin();

    document.addEventListener('click', onClick, true);
    window.addEventListener('popstate', onPopState);
    return () => {
      document.removeEventListener('click', onClick, true);
      window.removeEventListener('popstate', onPopState);
      if (timer.current) clearTimeout(timer.current);
    };
  }, []);

  return (
    <div
      aria-hidden
      data-navigation-progress={active ? 'active' : 'idle'}
      className="pointer-events-none fixed inset-x-0 top-0 z-[100] h-0.5 overflow-hidden"
    >
      <div
        className="h-full origin-left bg-primary transition-[transform,opacity] duration-500"
        style={{
          transform: active ? 'scaleX(1)' : 'scaleX(0)',
          opacity: active ? 1 : 0,
          transitionDuration: active ? '600ms' : '200ms',
          // An indeterminate crawl: it slows as it approaches the end, the way a
          // real progress bar should, without claiming a percentage it does not know.
          transitionTimingFunction: active ? 'cubic-bezier(0.1, 0.8, 0.2, 1)' : 'ease-out',
        }}
      />
    </div>
  );
}
