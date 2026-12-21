'use client';

import * as React from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { Filter, RefreshCw } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { formatDateTime } from '@/lib/dates';
import {
  loadCourierWebhookHistoryAction,
  retryCourierWebhookEventAction,
} from '@/features/courier/server/actions';
import { CourierWebhookRequestExpansion } from './courier-webhook-request-expansion';

export type CourierWebhookHistoryRowView = {
  id: string;
  provider: string;
  eventType: string | null;
  providerEventId: string | null;
  consignmentId: string | null;
  invoice: string | null;
  outcome: string;
  authentication: string;
  httpStatus: number;
  httpMethod: string;
  message: string | null;
  errorCode: string | null;
  receivedAt: string;
  durationMs: number | null;
  hasRawBody: boolean;
  courierEventId: string | null;
  order: { id: string; code: string } | null;
  courierEvent: {
    id: string;
    processed: boolean;
    processingResult: string | null;
    normalizedStatus: string | null;
    rawStatus: string | null;
    eventType: string;
  } | null;
};

type Page = Awaited<ReturnType<typeof loadCourierWebhookHistoryAction>>;

const RESULTS = [
  { value: 'processed', label: 'Processed' },
  { value: 'duplicate', label: 'Duplicate' },
  { value: 'unmatched', label: 'Unmatched' },
  { value: 'conflict', label: 'Conflict / mismatch' },
  { value: 'rejected', label: 'Rejected' },
  { value: 'failed', label: 'Failed' },
  { value: 'pending', label: 'Unfinished' },
];

const AUTHENTICATION = [
  { value: 'VERIFIED', label: 'Authenticated' },
  { value: 'INVALID_SIGNATURE', label: 'Bad signature' },
  { value: 'MISSING_CREDENTIALS', label: 'No credentials' },
  { value: 'NOT_CHECKED', label: 'Not checked' },
];

const OUTCOME_VARIANT: Record<string, 'success' | 'muted' | 'warning' | 'destructive' | 'outline'> = {
  PROCESSED: 'success',
  DUPLICATE: 'muted',
  UNMATCHED: 'warning',
  CONFLICT: 'warning',
  REJECTED: 'outline',
  FAILED: 'destructive',
  PENDING: 'outline',
};

function isRetryable(row: CourierWebhookHistoryRowView): boolean {
  if (!row.courierEventId || !row.courierEvent || row.courierEvent.processed) return false;
  if (row.authentication !== 'VERIFIED') return false;
  const marker = row.courierEvent.processingResult ?? row.message ?? '';
  return marker.startsWith('Unmatched:') || marker.startsWith('Mismatch:');
}

/**
 * Audited webhook history.
 *
 * One row per HTTP attempt, newest first, with the provider, the logical event,
 * the matched order, the authentication result, the HTTP status and the
 * processing result at a glance. Secondary detail — including raw material —
 * loads on demand.
 */
export function CourierWebhookHistory({
  initialRows,
  initialCursor,
  canRevealRaw,
  options,
}: {
  initialRows: CourierWebhookHistoryRowView[];
  initialCursor: string | null;
  canRevealRaw: boolean;
  options: { providers: string[]; eventTypes: string[] };
}) {
  const router = useRouter();
  const [rows, setRows] = React.useState(initialRows);
  const [cursor, setCursor] = React.useState(initialCursor);
  const [pending, setPending] = React.useState(false);
  const [retrying, setRetrying] = React.useState<string | null>(null);
  const [filters, setFilters] = React.useState({ provider: '', result: '', authentication: '', eventType: '', query: '' });
  const [applied, setApplied] = React.useState(filters);

  const fetchPage = React.useCallback(async (nextCursor: string | null, nextFilters: typeof filters) => {
    setPending(true);
    try {
      const result = await loadCourierWebhookHistoryAction({
        provider: nextFilters.provider || null,
        result: nextFilters.result || null,
        authentication: nextFilters.authentication || null,
        eventType: nextFilters.eventType || null,
        query: nextFilters.query || null,
        cursor: nextCursor,
      });
      if (!result.ok) {
        toast.error(result.error);
        return;
      }
      const page = result.data as Extract<Page, { ok: true }>['data'];
      setRows((current) => (nextCursor === null ? page.rows : [...current, ...page.rows]));
      setCursor(page.nextCursor);
    } finally {
      setPending(false);
    }
  }, []);

  const applyFilters = (event: React.FormEvent) => {
    event.preventDefault();
    setApplied(filters);
    void fetchPage(null, filters);
  };

  const clearFilters = () => {
    const empty = { provider: '', result: '', authentication: '', eventType: '', query: '' };
    setFilters(empty);
    setApplied(empty);
    void fetchPage(null, empty);
  };

  const retry = async (row: CourierWebhookHistoryRowView) => {
    if (!row.courierEventId) return;
    setRetrying(row.id);
    try {
      const result = await retryCourierWebhookEventAction({ eventId: row.courierEventId });
      if (result.ok) {
        toast.success(result.data.orderId ? 'Event matched and applied.' : 'Event reviewed; no order was matched.');
        await fetchPage(null, applied);
        router.refresh();
      } else {
        toast.error(result.error);
      }
    } finally {
      setRetrying(null);
    }
  };

  return (
    <div className="space-y-3">
      <form onSubmit={applyFilters} className="grid gap-2 sm:grid-cols-2 lg:grid-cols-5">
        <div className="space-y-1">
          <Label className="text-xs" htmlFor="webhook-provider">Provider</Label>
          <Select value={filters.provider || 'ALL'} onValueChange={(value) => setFilters((current) => ({ ...current, provider: value === 'ALL' ? '' : value }))}>
            <SelectTrigger id="webhook-provider"><SelectValue placeholder="Any provider" /></SelectTrigger>
            <SelectContent>
              <SelectItem value="ALL">Any provider</SelectItem>
              {options.providers.map((provider) => <SelectItem key={provider} value={provider}>{provider}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1">
          <Label className="text-xs" htmlFor="webhook-result">Result</Label>
          <Select value={filters.result || 'ALL'} onValueChange={(value) => setFilters((current) => ({ ...current, result: value === 'ALL' ? '' : value }))}>
            <SelectTrigger id="webhook-result"><SelectValue placeholder="Any result" /></SelectTrigger>
            <SelectContent>
              <SelectItem value="ALL">Any result</SelectItem>
              {RESULTS.map((result) => <SelectItem key={result.value} value={result.value}>{result.label}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1">
          <Label className="text-xs" htmlFor="webhook-auth">Authentication</Label>
          <Select value={filters.authentication || 'ALL'} onValueChange={(value) => setFilters((current) => ({ ...current, authentication: value === 'ALL' ? '' : value }))}>
            <SelectTrigger id="webhook-auth"><SelectValue placeholder="Any authentication" /></SelectTrigger>
            <SelectContent>
              <SelectItem value="ALL">Any authentication</SelectItem>
              {AUTHENTICATION.map((entry) => <SelectItem key={entry.value} value={entry.value}>{entry.label}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1">
          <Label className="text-xs" htmlFor="webhook-type">Event type</Label>
          <Input
            id="webhook-type"
            value={filters.eventType}
            onChange={(event) => setFilters((current) => ({ ...current, eventType: event.target.value }))}
            placeholder={options.eventTypes[0] ?? 'delivery_status'}
            maxLength={60}
          />
        </div>
        <div className="space-y-1">
          <Label className="text-xs" htmlFor="webhook-search">Search</Label>
          <Input
            id="webhook-search"
            value={filters.query}
            onChange={(event) => setFilters((current) => ({ ...current, query: event.target.value }))}
            placeholder="Request/event ID, consignment, invoice, order"
            maxLength={120}
          />
        </div>
        <div className="flex items-end gap-2 sm:col-span-2 lg:col-span-5">
          <Button type="submit" size="sm" loading={pending && applied !== filters}>
            <Filter className="size-3.5" /> Apply filters
          </Button>
          <Button type="button" size="sm" variant="ghost" onClick={clearFilters} disabled={pending}>
            Clear
          </Button>
        </div>
      </form>

      {rows.length === 0 ? (
        <p className="rounded-lg border border-dashed px-3 py-6 text-center text-sm text-muted-foreground">
          No webhook requests match these filters. Every delivery attempt — including rejected ones — appears here.
        </p>
      ) : (
        <div className="space-y-2">
          {rows.map((row) => (
            <details key={row.id} className="group rounded-md border px-3 py-2 text-xs">
              <summary className="flex cursor-pointer list-none flex-wrap items-start justify-between gap-2">
                <span className="flex min-w-0 flex-wrap items-center gap-1.5">
                  <Badge variant="outline">{row.provider}</Badge>
                  <span className="font-medium">{row.eventType ?? row.courierEvent?.eventType ?? 'unparsed request'}</span>
                  {row.order ? (
                    <Link href={`/orders/${row.order.id}`} onClick={(click) => click.stopPropagation()} className="font-mono underline-offset-2 hover:underline">
                      {row.order.code}
                    </Link>
                  ) : null}
                  <Badge variant={OUTCOME_VARIANT[row.outcome] ?? 'outline'}>{row.outcome.toLowerCase()}</Badge>
                  <Badge variant={row.authentication === 'VERIFIED' ? 'success' : row.authentication === 'NOT_CHECKED' ? 'muted' : 'destructive'}>
                    {row.authentication === 'VERIFIED' ? 'authenticated' : row.authentication.replaceAll('_', ' ').toLowerCase()}
                  </Badge>
                  <Badge variant={row.httpStatus >= 500 ? 'destructive' : row.httpStatus >= 400 ? 'warning' : 'muted'}>HTTP {row.httpStatus}</Badge>
                  {row.httpMethod === 'RETRY' ? <Badge variant="info">staff retry</Badge> : null}
                  {row.courierEvent?.rawStatus ? <Badge variant="muted">{row.courierEvent.rawStatus}</Badge> : null}
                </span>
                <time className="shrink-0 text-muted-foreground" dateTime={row.receivedAt}>{formatDateTime(new Date(row.receivedAt))}</time>
              </summary>
              <div className="mt-2 space-y-2">
                <p className="text-muted-foreground">{row.message ?? 'This attempt was recorded without a result message.'}</p>
                <p className="break-all font-mono text-[11px] text-muted-foreground">
                  Request {row.id}
                  {row.providerEventId ? ` · event ${row.providerEventId}` : ''}
                  {row.consignmentId ? ` · consignment ${row.consignmentId}` : ''}
                  {row.invoice ? ` · invoice ${row.invoice}` : ''}
                </p>
                <CourierWebhookRequestExpansion requestId={row.id} canRevealRaw={canRevealRaw} />
                {isRetryable(row) ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => void retry(row)}
                    loading={retrying === row.id}
                    disabled={retrying !== null}
                  >
                    <RefreshCw className="size-3.5" /> Retry matching after linking the consignment
                  </Button>
                ) : null}
              </div>
            </details>
          ))}
        </div>
      )}

      {cursor ? (
        <Button type="button" variant="outline" size="sm" onClick={() => void fetchPage(cursor, applied)} loading={pending}>
          Load older requests
        </Button>
      ) : rows.length > 0 ? (
        <p className="text-xs text-muted-foreground">No older requests.</p>
      ) : null}
    </div>
  );
}
