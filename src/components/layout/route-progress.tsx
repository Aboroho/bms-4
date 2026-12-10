'use client';

import * as React from 'react';
import { usePathname, useSearchParams } from 'next/navigation';

/**
 * A thin progress bar under the top bar while a navigation is in flight.
 *
 * App Router transitions do not expose a "loading" boolean for arbitrary links,
 * so this watches for a changed path/search and shows the bar until the new
 * route has been committed. It gives instant feedback on slow connections,
 * where the route skeleton alone can take a second to appear.
 */
export function RouteProgress() {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [visible, setVisible] = React.useState(false);
  const key = `${pathname}?${searchParams.toString()}`;
  const previous = React.useRef(key);

  React.useEffect(() => {
    if (previous.current === key) return;
    previous.current = key;
    setVisible(false);
  }, [key]);

  React.useEffect(() => {
    const onClick = (event: MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const anchor = (event.target as HTMLElement | null)?.closest('a');
      if (!anchor) return;
      const href = anchor.getAttribute('href');
      if (!href || href.startsWith('#') || href.startsWith('http') || anchor.target === '_blank' || anchor.hasAttribute('download')) return;
      if (href === `${window.location.pathname}${window.location.search}`) return;
      setVisible(true);
    };
    document.addEventListener('click', onClick);
    return () => document.removeEventListener('click', onClick);
  }, []);

  // Never leave the bar stuck if a navigation is cancelled.
  React.useEffect(() => {
    if (!visible) return;
    const timer = window.setTimeout(() => setVisible(false), 10000);
    return () => window.clearTimeout(timer);
  }, [visible]);

  /*
   * The old bar was a 2px strip sitting on the header's bottom border, in
   * `bg-primary` — at that size it blended into the border and read as nothing
   * happening. It is taller now, sits above the header's stacking context, and
   * has a track behind it so the moving segment has something to sweep across.
   */
  return (
    <div aria-hidden className="pointer-events-none absolute inset-x-0 bottom-0 z-50 h-[3px] overflow-hidden">
      {visible ? <div className="absolute inset-0 bg-primary/15" /> : null}
      <div
        className={
          visible
            ? 'relative h-full w-full origin-left animate-[route-progress_1.1s_ease-in-out_infinite] bg-primary shadow-[0_0_6px] shadow-primary'
            : 'relative h-full w-full bg-primary opacity-0'
        }
      />
    </div>
  );
}
