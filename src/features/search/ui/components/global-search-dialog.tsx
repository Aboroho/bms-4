'use client';

import * as React from 'react';
import { Search, SearchX } from 'lucide-react';

import { FullScreenDialog } from '@/components/shared/fullscreen-dialog';
import { useIsMobile } from '@/components/shared/responsive-dialog';
import { Spinner } from '@/components/shared/spinner';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import type { GlobalSearchAccess, GlobalSearchResult } from '@/features/search/application/queries/search';
import { searchGlobalAction, type GlobalSearchActionResult } from '@/features/search/server/actions';
import { SearchResults } from './search-results';

type SearchPanelState = 'idle' | 'loading' | 'ok' | 'error' | 'forbidden';

/**
 * The shared search body: query field + submit, then a local results region.
 *
 * Searching is entirely local to this panel — submitting calls the
 * `searchGlobalAction` server action and renders the outcome in place. It
 * never navigates (thus no router or anchor activity), so the app-wide
 * NavigationProgress bar cannot activate; the loading indicator below is
 * the only progress shown. A monotonic request id drops stale responses:
 * if the user searches again before an earlier request settles, the older
 * response is ignored when it eventually arrives.
 */
function SearchPanel({ onResultNavigate }: { onResultNavigate: () => void }) {
  const [query, setQuery] = React.useState('');
  const [state, setState] = React.useState<SearchPanelState>('idle');
  const [searchedQuery, setSearchedQuery] = React.useState('');
  const [result, setResult] = React.useState<GlobalSearchResult | null>(null);
  const [access, setAccess] = React.useState<GlobalSearchAccess | null>(null);
  const requestIdRef = React.useRef(0);

  const runSearch = React.useCallback(async (raw: string) => {
    const q = raw.trim();
    if (!q) return;
    const requestId = ++requestIdRef.current;
    setSearchedQuery(q);
    setState('loading');
    try {
      const outcome: GlobalSearchActionResult = await searchGlobalAction(q);
      if (requestId !== requestIdRef.current) return;
      if (outcome.status === 'ok') {
        setResult(outcome.result);
        setAccess(outcome.access);
        setState('ok');
      } else {
        // 'forbidden' (no orders/inventory read) and 'unauthenticated'
        // (session ended mid-use) both surface as the access state.
        setResult(null);
        setAccess(null);
        setState('forbidden');
      }
    } catch {
      if (requestId !== requestIdRef.current) return;
      setState('error');
    }
  }, []);

  const loading = state === 'loading';
  const hasResults = (result?.orders.length ?? 0) > 0 || (result?.products.length ?? 0) > 0;

  const handleResultsClick = (event: React.MouseEvent<HTMLDivElement>) => {
    // A result link is about to navigate the persistent shell; close the
    // search surface so it does not linger over the destination page.
    if (event.target instanceof HTMLElement && event.target.closest('a')) {
      onResultNavigate();
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <form
        role="search"
        className="flex items-center gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          void runSearch(query);
        }}
      >
        <div className="relative min-w-0 flex-1">
          <Search
            className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
            aria-hidden
          />
          <Input
            type="text"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Phone, order number, SKU or product name"
            aria-label="Search orders and products"
            autoFocus
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            inputMode="search"
            enterKeyHint="search"
            className="pl-9"
          />
        </div>
        <Button type="submit" disabled={!query.trim()} className="shrink-0">
          {loading ? (
            <span
              aria-hidden
              className="inline-block size-4 animate-spin rounded-full border-2 border-current border-r-transparent opacity-70"
            />
          ) : null}
          Search
        </Button>
      </form>

      <div className="min-h-0 flex-1 overflow-y-auto pt-4" onClick={handleResultsClick}>
        {state === 'loading' ? (
          <div className="flex justify-center py-8">
            <Spinner label="Searching…" />
          </div>
        ) : state === 'error' ? (
          <div className="flex flex-col items-center gap-3 py-6 text-center">
            <p className="text-sm text-muted-foreground">
              Search failed. Check your connection and try again.
            </p>
            <Button type="button" variant="outline" size="sm" onClick={() => void runSearch(searchedQuery)}>
              Retry
            </Button>
          </div>
        ) : state === 'forbidden' ? (
          <div className="flex flex-col items-center gap-2 py-6 text-center">
            <SearchX className="size-6 text-muted-foreground" aria-hidden />
            <p className="text-sm font-medium">No search access</p>
            <p className="max-w-xs text-xs text-muted-foreground">
              You do not have permission to view orders or inventory.
            </p>
          </div>
        ) : state === 'ok' && result && access ? (
          hasResults ? (
            <SearchResults result={result} access={access} />
          ) : (
            <div className="py-6 text-center">
              <p className="text-sm font-medium">No exact match found</p>
              <p className="mt-1 text-xs text-muted-foreground">
                No{' '}
                {[access.canReadOrders ? 'order' : null, access.canReadProducts ? 'product' : null]
                  .filter(Boolean)
                  .join(' or ')}{' '}
                matched “{searchedQuery}”.
              </p>
            </div>
          )
        ) : null}
      </div>
    </div>
  );
}

/**
 * Global search, opened from the topbar.
 *
 * Desktop renders a large centered modal (920px max width, results scroll
 * inside) whose only content is the search field, the Search button and the
 * results region — no header/description chrome. Phones render the shared
 * FullScreenDialog: the search owns the whole viewport with no draggable
 * handle and nothing to collapse or drag-dismiss. The query field and the
 * Search button sit pinned at the top of the frame (above the safe-area
 * inset), the results region scrolls independently below them, the close
 * button stays in the frame corner, and the dialog primitives lock the page
 * behind so it cannot scroll. State, server action, permission behaviour and
 * result rendering are the same shared SearchPanel on both shells, so the
 * two presentations can never diverge in what they search or show.
 */
export function GlobalSearchDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const isMobile = useIsMobile();
  const close = React.useCallback(() => onOpenChange(false), [onOpenChange]);

  if (isMobile) {
    return (
      <FullScreenDialog open={open} onOpenChange={onOpenChange} title="Search" description="Orders by phone or order number · products by SKU or name">
        <div className="flex min-h-0 flex-1 flex-col px-4 pb-[max(1rem,env(safe-area-inset-bottom))] pt-3">
          <SearchPanel onResultNavigate={close} />
        </div>
      </FullScreenDialog>
    );
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[calc(100dvh-3rem)] w-[calc(100vw-2rem)] max-w-[920px] flex-col gap-0 overflow-hidden p-0 sm:max-w-[920px]">
        <DialogTitle className="sr-only">Search</DialogTitle>
        <div className="flex min-h-0 flex-1 flex-col px-4 py-3 pr-14">
          <SearchPanel onResultNavigate={close} />
        </div>
      </DialogContent>
    </Dialog>
  );
}
