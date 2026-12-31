'use client';

import * as React from 'react';
import { FileSpreadsheet, Loader2, Plus, Search } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { formatDate } from '@/lib/dates';
import { listConnectionSpreadsheetsAction } from '../../server/actions';
import type { SelectedWorkbook, SpreadsheetListItem } from '../../shared';

const PAGE_SIZE = 20;
const SEARCH_DEBOUNCE_MS = 400;
/** Maximum height of the results region: long lists scroll INSIDE it, so the editor never grows unbounded. */
const RESULTS_MAX_HEIGHT_CLASS = 'max-h-72';

/**
 * Native BMS spreadsheet selector — the one workbook selection method for
 * order destinations. Searches the spreadsheets of the SELECTED Google
 * Sheets connection through the BMS server — the browser never talks to
 * Google directly and never sees tokens. Lists only Google Sheets files
 * excluding trashed items, includes Shared Drives where the account supports
 * them, paginates by cursor, and reports incomplete search coverage instead
 * of pretending the list was exhaustive.
 */
export function SpreadsheetListPanel(props: {
  storeId: string;
  connectionId: string;
  /** Spreadsheet ids already added to the destination selection. */
  selectedIds: string[];
  onAdd: (workbook: SelectedWorkbook) => void;
  disabled?: boolean;
  /** DOM id for the panel so the toggle can point at it via aria-controls. */
  panelId?: string;
}) {
  const { storeId, connectionId, selectedIds, onAdd, disabled, panelId = 'spreadsheet-list-panel' } = props;

  const [searchInput, setSearchInput] = React.useState('');
  const [search, setSearch] = React.useState('');
  const [results, setResults] = React.useState<SpreadsheetListItem[]>([]);
  const [nextPageToken, setNextPageToken] = React.useState<string | null>(null);
  const [incomplete, setIncomplete] = React.useState(false);
  const [loading, setLoading] = React.useState(false);
  const [loadingMore, setLoadingMore] = React.useState(false);
  const [addingId, setAddingId] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [reauthorizationNeeded, setReauthorizationNeeded] = React.useState(false);
  const requestSequence = React.useRef(0);

  // Debounce the search box: only settled text triggers queries.
  React.useEffect(() => {
    const timer = setTimeout(() => setSearch(searchInput.trim()), SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [searchInput]);

  const fetchPage = React.useCallback(
    async (pageToken: string | null, mode: 'replace' | 'append') => {
      const requestId = ++requestSequence.current;
      if (mode === 'replace') setLoading(true);
      else setLoadingMore(true);
      setError(null);
      try {
        const response = await listConnectionSpreadsheetsAction({
          storeId,
          connectionId,
          search: search || null,
          pageToken,
          pageSize: PAGE_SIZE,
        });
        if (requestSequence.current !== requestId) return; // a newer query superseded this one
        if (!response.ok) {
          if (response.code === 'METADATA_SCOPE_REAUTHORIZATION_REQUIRED') {
            setReauthorizationNeeded(true);
          }
          throw new Error(response.error);
        }
        setReauthorizationNeeded(false);
        setResults((current) => {
          if (mode === 'replace') return response.data.spreadsheets;
          // Cursor pages could overlap if Google re-indexed between calls;
          // dedupe by id so "Load more" never shows a workbook twice.
          const seen = new Set(current.map((item) => item.spreadsheetId));
          return [...current, ...response.data.spreadsheets.filter((item) => !seen.has(item.spreadsheetId))];
        });
        setNextPageToken(response.data.nextPageToken);
        setIncomplete(response.data.incomplete);
      } catch (caught) {
        if (requestSequence.current !== requestId) return;
        setError(caught instanceof Error ? caught.message : 'Spreadsheets could not be loaded.');
      } finally {
        if (requestSequence.current === requestId) {
          setLoading(false);
          setLoadingMore(false);
        }
      }
    },
    [connectionId, search, storeId],
  );

  // First page (or a fresh first page) whenever the settled search changes.
  React.useEffect(() => {
    if (!connectionId) return;
    void fetchPage(null, 'replace');
  }, [connectionId, fetchPage]); // fetchPage tracks `search`

  const add = async (item: SpreadsheetListItem) => {
    if (selectedIds.includes(item.spreadsheetId)) return;
    setAddingId(item.spreadsheetId);
    try {
      onAdd({ id: item.spreadsheetId, name: item.name });
    } finally {
      setAddingId(null);
    }
  };

  if (reauthorizationNeeded) {
    return (
      <div className="space-y-2 rounded-md border bg-muted/30 p-3" data-testid="spreadsheet-list-panel" id={panelId}>
        <p className="rounded-md bg-warning/15 px-3 py-2 text-sm text-warning-foreground" role="alert">
          This connection was authorized before account-wide spreadsheet listing existed, so BMS cannot list its
          spreadsheets. Reauthorize the connection under Integrations to grant read-only spreadsheet metadata
          access, then search again.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-2 rounded-md border bg-muted/30 p-3" data-testid="spreadsheet-list-panel" id={panelId}>
      <div className="relative">
        <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
        <Input
          value={searchInput}
          onChange={(event) => setSearchInput(event.target.value)}
          placeholder="Search spreadsheets by name…"
          className="pl-8"
          aria-label="Search spreadsheets by name"
          disabled={disabled}
        />
      </div>

      {incomplete ? (
        <p className="text-xs text-warning-foreground" role="status">
          Some locations (e.g. certain Shared Drives) could not be searched — results may be incomplete.
        </p>
      ) : null}
      {error ? (
        <p className="text-sm text-destructive" role="alert">
          {error}
        </p>
      ) : null}

      {loading ? (
        <p className="flex items-center gap-2 px-1 py-2 text-sm text-muted-foreground">
          <Loader2 className="size-4 animate-spin" /> Loading spreadsheets…
        </p>
      ) : results.length === 0 && !error ? (
        <p className="px-1 py-2 text-sm text-muted-foreground">
          {search ? 'No spreadsheets match this search.' : 'No spreadsheets are visible to this connection.'}
        </p>
      ) : (
        /*
         * The results scroll INSIDE this bounded region (min-w-0 keeps the
         * row content from pushing it wider): twenty hits plus more pages
         * never stretch the editor, and the search box and pagination
         * controls stay visible outside the scroll area.
         */
        <ul
          className={`min-w-0 space-y-1 overflow-y-auto overscroll-contain pr-0.5 ${RESULTS_MAX_HEIGHT_CLASS}`}
          data-testid="spreadsheet-list-results"
        >
          {results.map((item) => {
            const added = selectedIds.includes(item.spreadsheetId);
            return (
              <li
                key={item.spreadsheetId}
                className="flex items-center gap-2 rounded-md border bg-background px-2.5 py-1.5"
              >
                <FileSpreadsheet className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium">{item.name}</span>
                  <span className="block truncate text-xs text-muted-foreground">
                    Modified {formatDate(item.modifiedAt)}
                  </span>
                </span>
                <Button
                  type="button"
                  size="sm"
                  variant={added ? 'outline' : 'secondary'}
                  className="h-8 shrink-0"
                  disabled={disabled || added || addingId === item.spreadsheetId}
                  onClick={() => void add(item)}
                  data-testid={`spreadsheet-add-${item.spreadsheetId}`}
                >
                  {added ? (
                    'Added'
                  ) : (
                    <>
                      <Plus className="size-4" /> Add
                    </>
                  )}
                </Button>
              </li>
            );
          })}
        </ul>
      )}

      {nextPageToken && !loading ? (
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={loadingMore || disabled}
          onClick={() => void fetchPage(nextPageToken, 'append')}
        >
          {loadingMore ? <Loader2 className="size-4 animate-spin" /> : null}
          Load more
        </Button>
      ) : null}

      <p className="text-xs text-muted-foreground">
        Listed through BMS under the selected connection’s Google account — names and dates only, never file
        contents. Add one or several workbooks, then choose a worksheet below.
      </p>
    </div>
  );
}
