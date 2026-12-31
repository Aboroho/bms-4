'use client';

import * as React from 'react';
import { usePathname, useSearchParams } from 'next/navigation';

import { setQueryParam, urlWithQuery } from '@/lib/url-params';

/**
 * URL-persistent tab selection for client-owned tabs — tabs whose full content
 * is already available on the client (product detail, order detail, courier
 * payment reconciliation, catalogue settings).
 *
 * The selected tab lives in the URL query (the `tab` key unless told
 * otherwise), and the URL is the single source of truth:
 *
 *  • The active tab is derived from the current search params on EVERY render,
 *    never from a one-time state initializer — so opening or sharing a URL,
 *    reloading, and browser Back/Forward all restore the right tab, and a tab
 *    that has become unavailable falls back safely.
 *  • `setValue` writes the new tab with `history.replaceState` — Next.js's
 *    supported native-history integration, which re-synchronises
 *    `useSearchParams` and re-renders this component. Tab switches therefore
 *    never push a history entry: Back after browsing several tabs returns to
 *    the route the user came from, not to a previous tab. Navigating to
 *    another route still pushes normally.
 *  • Selecting the page's default tab removes the parameter again, keeping the
 *    URL clean (`/products/123` rather than `/products/123?tab=overview`).
 *  • Every unrelated query parameter (the product page's `variant`, filters,
 *    anything added later) survives: the helper clones the full query and
 *    touches only the tab key.
 *
 * The tab change is purely client-side — no Server Component re-render and no
 * refetch, because the panels are already in hand. Server-controlled tabs
 * (where the query decides what the server renders) use `<Link replace>` or
 * `router.replace` instead — never this hook.
 */
export function useTabQueryParam({
  values,
  fallback,
  key = 'tab',
}: {
  /** The tab ids actually rendered right now — permissions and conditions applied. */
  values: readonly string[];
  /** The tab shown when the parameter is missing or invalid: the page's default. */
  fallback: string;
  /** Query parameter name. Defaults to `tab`. */
  key?: string;
}): { value: string; setValue: (next: string) => void } {
  const searchParams = useSearchParams();
  const pathname = usePathname();

  // An empty values list has no tab to show; callers render nothing in that
  // case, but the hook still has to return something stable.
  const defaultTab = values.includes(fallback) ? fallback : values[0] ?? '';

  // Derived, not initialized: a URL that changed behind the component's back
  // (Back/Forward, a Link, a form) is reflected on the very next render.
  const requested = searchParams.get(key);
  const fromUrl = requested !== null && values.includes(requested) ? requested : defaultTab;

  /*
   * The click is reflected immediately: the panel must switch without waiting
   * for the router to re-render with the new search params. The optimistic
   * value is dropped the moment the router's search params change — our own
   * replaceState syncing back through Next, or any Back/Forward/Link restore —
   * so the URL always ends up authoritative.
   */
  const [optimistic, setOptimistic] = React.useState<string | null>(null);
  React.useEffect(() => {
    setOptimistic(null);
  }, [searchParams]);
  const value = optimistic ?? fromUrl;

  const setValue = React.useCallback(
    (next: string) => {
      if (!values.includes(next)) return;
      setOptimistic(next);
      // replaceState — never push: in-page tab switches must not grow the
      // history stack. `setQueryParam` clones the query exactly as the router
      // last rendered it (the same source the active tab is derived from) and
      // touches only the tab key; every unrelated parameter survives.
      const search = setQueryParam(new URLSearchParams(searchParams.toString()), key, next === defaultTab ? null : next);
      const hash = window.location.hash ?? '';
      window.history.replaceState(null, '', urlWithQuery(pathname, search) + hash);
    },
    [defaultTab, key, pathname, searchParams, values],
  );

  return { value, setValue };
}
